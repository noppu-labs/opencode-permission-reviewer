import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
import { touchesProtectedConfig } from "../src/modules/review/services/protected-config.ts";
import { namesTarget } from "../src/modules/review/services/protected-config-program-paths.ts";
import { request } from "./helpers.ts";

const GLOBAL = join(homedir(), ".config/opencode/permission-reviewer.jsonc");

const asks = (command: string, config = GLOBAL): boolean =>
  touchesProtectedConfig(
    request({
      permission: "bash",
      patterns: [command],
      metadata: { command },
      always: [],
    }),
    config,
    ["/srv/project"],
    parseCommand(command),
    "shell",
  );

const doc = (head: string, body: string, rest = ""): string =>
  `${head} <<'E'\n${body}\nE${rest}`;
const python = (body: string): string => doc("python3 -", body);
const write = (path: string): string => `Path("${path}").write_text("x")`;

describe("a script that names a protected file in full is routed", () => {
  test.each([
    "AGENTS.md",
    "CLAUDE.md",
    ".opencode/x.md",
    ".local/share/opencode/AGENTS.md",
    ".local/share/opencode/opencode.json",
    ".local/share/opencode/permission-reviewer-isolated-v2/AGENTS.md",
  ])("%s", (file) => {
    expect(asks(python(write(join(homedir(), file))))).toBe(true);
    expect(asks(python(write(`~/${file}`)))).toBe(true);
    expect(asks(python(write(`$HOME/${file}`)))).toBe(true);
    expect(asks(python(write(`\${HOME}/${file}`)))).toBe(true);
  });

  test.each([
    doc("node -", `fs.writeFileSync('${homedir()}/AGENTS.md','x')`),
    doc("cat > a.py", write("~/AGENTS.md"), "\npython3 a.py"),
    doc("cat > a.ts", "const file = `~/AGENTS.md`;"),
    doc("tee a.md a.ts", write("~/AGENTS.md")),
    doc("python3 - > a.txt", write("~/AGENTS.md")),
  ])("by another reader: %s", (command) => expect(asks(command)).toBe(true));

  test.each([
    'open("~/AGENTS.md","w")',
    "open('~/AGENTS.md','w')",
    'os.system("cp a ~/AGENTS.md")',
    'os.system("cp a ~/AGENTS.md;ls")',
    'os.system("cp a ~/AGENTS.md\\n")',
    'run(["cp","a","~/AGENTS.md"])',
    "f=~/AGENTS.md",
    "{a:~/AGENTS.md}",
    write("~//x/../AGENTS.md"),
    write("~/agents.md"),
    write("~/.opencode/{name}"),
  ])("whatever sign ends the path: %s", (body) =>
    expect(asks(python(body))).toBe(true),
  );
});

describe("the real place of a linked config file", () => {
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "program-paths-")));
    mkdirSync(join(root, "config"));
    mkdirSync(join(root, "my files (a)"));
    writeFileSync(join(root, "my files (a)/o.json"), "{}");
    writeFileSync(join(root, "tui.json"), "{}");
    symlinkSync(
      join(root, "my files (a)/o.json"),
      join(root, "config/opencode.json"),
    );
    symlinkSync(join(root, "tui.json"), join(root, "config/tui.json"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test.each(["my files (a)/o.json", "tui.json"])("%s", (file) => {
    const config = join(root, "config/permission-reviewer.json");
    expect(asks(python(write(join(root, file))), config)).toBe(true);
    expect(asks(python(write(join(root, "other.json"))), config)).toBe(false);
  });
});

describe("other text in a script is not routed", () => {
  test.each([
    write("docs/a.md"),
    write("/srv/project/AGENTS.md"),
    write("AGENTS.md"),
    write("/tmp/opencode/a.json"),
    write("~/projects/a/AGENTS.md"),
    'get("https://example.com/AGENTS.md")',
    "re.sub(r'/(\\w+)/[^/]*/\\.opencode/', '', text)",
    `const file = \`\${dir}/opencode/\${name}.md\`;`,
    `const file = \`\${root}/AGENTS.md\`;`,
    "total = a / b / c  # ~/ is the home folder",
  ])("%s", (body) => {
    expect(asks(python(body))).toBe(false);
    expect(asks(doc("cat > a.ts", body, "\nbun a.ts"))).toBe(false);
  });

  test.each(["cat > a.md", "tee a.txt b.md", "cat"])(
    "a note that names such a file: %s",
    (head) => {
      const note = doc(head, "See `~/AGENTS.md`");
      expect(asks(note)).toBe(false);
      expect(asks(`${note}\n${python("print(1)")}`)).toBe(true);
    },
  );
});

describe("a very long script", () => {
  const paths = (count: number): string =>
    Array.from({ length: count }, (_, index) => `"/srv/${index}"`).join("\n");

  test("with many paths is routed above the limit", () => {
    expect(asks(python(paths(2000)))).toBe(false);
    expect(asks(python(paths(2001)))).toBe(true);
  });

  test("is routed when its text is over the limit", () => {
    expect(asks(python("x".repeat(131_000)))).toBe(false);
    expect(asks(python("x".repeat(132_000)))).toBe(true);
  });

  test.each(["/", "~/", "/a", "~", "$HOME/"])(
    "of %s only takes a short time",
    (part) => {
      const body = part.repeat(Math.floor(100_000 / part.length));
      const started = performance.now();
      asks(python(body));
      asks(python(body.match(/.{1,60}/g)?.join(" ") ?? ""));
      expect(performance.now() - started).toBeLessThan(2000);
    },
  );
});

test.each(["0", "1"])(
  "a script with a reserved sign U+000%s is routed",
  (digit) => {
    const sign = String.fromCharCode(Number(digit));
    expect(asks(python(`x${sign}`))).toBe(true);
  },
);

test.each([
  ['os.system("x\\n/srv/conf")', true],
  ['os.system("xn/srv/conf")', false],
])("a target outside the home folder after an escape: %s", (text, expected) => {
  expect(namesTarget([text], ["/srv/conf"], "/Users/x")).toBe(expected);
});

describe("marked names", () => {
  test("are found in another letter case", () => {
    const home = "/Users/John Smith";
    expect(
      namesTarget(["/users/john smith/AGENTS.md"], [`${home}/AGENTS.md`], home),
    ).toBe(true);
  });

  test("a longer name is used before a shorter one that starts it", () => {
    const targets = [
      "/Users/me/My Files/AGENTS.md",
      "/Users/me/My Files (a)/o.json",
    ];
    expect(
      namesTarget(["/Users/me/My Files (a)/o.json"], targets, "/Users/me"),
    ).toBe(true);
  });
});

test("a script that starts a written file and prints into a note is routed", () => {
  const body = `const x = \`\${dir}/opencode/a\`;`;
  const note = doc("cat > a.md", "x");
  const script = doc("python3 - > a.txt", `${body}\na.md`);
  expect(asks(`${note}\n${script}`)).toBe(true);
});

describe("home and path forms in a script", () => {
  test.each([
    `os.system('cp a "$HOME"/AGENTS.md')`,
    `os.system('cp a "\${HOME}"/AGENTS.md')`,
    `os.system("cp a '${homedir()}'/AGENTS.md")`,
    `os.system('cp a "$HOME"/.opencode/x.md')`,
    `os.system('cp a "~"/AGENTS.md')`,
    `os.system("cp a \\"$HOME\\"/AGENTS.md")`,
  ])("is routed: %s", (body) => expect(asks(python(body))).toBe(true));

  test("a script that is started from a written file is routed", () => {
    const command = doc(
      "cat > a.js",
      `execSync('cp a "$HOME"/AGENTS.md')`,
      "\nnode a.js",
    );
    expect(asks(command)).toBe(true);
  });

  test("a path split by a continued line is routed", () => {
    const body = ["os.system('cp a ~/AGE", "\nNTS.md')"].join("\\");
    expect(asks(python(body))).toBe(true);
  });

  test.each([
    `os.system("x\\n~/AGENTS.md")`,
    `os.system("x\\n${homedir()}/AGENTS.md")`,
  ])("a path after an escaped newline is routed: %s", (body) =>
    expect(asks(python(body))).toBe(true),
  );

  test("a home path after an option is routed", () => {
    expect(asks(python(`os.system("tar -C$HOME/.opencode x")`))).toBe(true);
  });
});

describe("a home part after a value that may be empty", () => {
  const home = "/Users/me";
  const fstring = (
    prefix: string,
    value: string,
    rest = "/AGENTS.md",
  ): string => `os.system(f"install a ${prefix}${value}${rest}")`;
  const shellLike = (value: string, rest = "/AGENTS.md"): string =>
    `os.system('install a \${DESTDIR}${value}${rest}')`;
  const template = (
    prefix: string,
    value: string,
    rest = "/AGENTS.md",
  ): string => `run(\`install a $${prefix}${value}${rest}\`);`;
  const names = (line: string, where = home): boolean =>
    namesTarget([line], [`${where}/AGENTS.md`, `${where}/.opencode`], where);

  test.each([
    fstring("{prefix}", home),
    fstring("{a}{b}", home),
    fstring("{prefix}", home, "/.opencode/x.md"),
    shellLike(home),
    shellLike(home, "/.opencode/x.md"),
    template("{prefix}", home),
    template("{a}{b}", home),
    template("{prefix}", home, "/.opencode/x.md"),
  ])("a written home after a value asks by namesTarget: %s", (line) =>
    expect(names(line)).toBe(true),
  );

  test.each([
    template("{b}", "~", `"${home}/AGENTS.md"`),
    fstring("x{2}", home, `'${home}/AGENTS.md'`),
  ])("a quote after a value leaves the next path read: %s", (line) =>
    expect(names(line)).toBe(true),
  );

  test("a quote after a value leaves a path outside the home read", () => {
    const line = template("{b}", "~", '"/srv/conf"');
    expect(namesTarget([line], ["/srv/conf"], home)).toBe(true);
  });

  test.each([
    fstring("{prefix}", "~"),
    fstring("{a}{b}", "~"),
    fstring("{prefix}", "~", "/.opencode/x.md"),
    shellLike("~"),
    shellLike("~", "/.opencode/x.md"),
  ])("a ~ after a value asks in a python script: %s", (line) =>
    expect(asks(python(line))).toBe(true),
  );

  const templates = [
    template("{prefix}", "~"),
    template("{a}{b}", "~"),
    template("{prefix}", "~", "/.opencode/x.md"),
  ];
  test.each(templates)("a ~ after a value asks in a node script: %s", (line) =>
    expect(asks(doc("node -", line))).toBe(true),
  );
  test.each(templates)(
    "a ~ after a value asks in a written script: %s",
    (line) => {
      expect(asks(doc("cat > a.ts", line, "\nbun a.ts"))).toBe(true);
    },
  );

  test("a home with a blank asks by namesTarget", () => {
    const named = "/Users/John Smith";
    expect(names(fstring("{prefix}", named), named)).toBe(true);
    expect(names(fstring("{prefix}", "~", "/.opencode/x.md"), named)).toBe(
      true,
    );
  });

  test("a home of one part asks with ~ after a value", () => {
    const small = "/app";
    expect(names(fstring("{prefix}", "~"), small)).toBe(true);
  });

  test.each([
    shellLike("$HOME"),
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    shellLike("${HOME}"),
  ])("a variable home after a value still asks: %s", (line) => {
    expect(asks(python(line))).toBe(true);
    expect(names(line)).toBe(true);
  });

  test.each([
    fstring("{prefix}", "~", "/projects/AGENTS.md"),
    fstring("{prefix}", "~", "/AGENTS.md.bak"),
  ])("a path outside the targets stays free: %s", (line) =>
    expect(asks(python(line))).toBe(false),
  );

  test.each([
    fstring("{prefix}", home, "/projects/AGENTS.md"),
    fstring("{prefix}", home, "/AGENTS.md.bak"),
  ])("a written path outside the targets stays free: %s", (line) =>
    expect(names(line)).toBe(false),
  );
});

describe("a home with a blank", () => {
  const home = "/Users/John Smith";
  const targets = [
    `${home}/AGENTS.md`,
    `${home}/CLAUDE.md`,
    `${home}/.opencode`,
    `${home}/opencode.json`,
  ];
  const names = (text: string): boolean => namesTarget([text], targets, home);

  test.each([
    "~/AGENTS.md",
    "~//AGENTS.md",
    "~/./.opencode/x",
    "$HOME/x/../AGENTS.md",
    `${home}/AGENTS.md`,
    `${home}//AGENTS.md`,
    `file://${home}/AGENTS.md`,
    `${home}/agents.md`,
  ])("is routed: %s", (text) => expect(names(text)).toBe(true));

  test.each([
    `${home}/AGENTS.md.bak`,
    `${home}/CLAUDE.mdx`,
    `${home}/opencode.jsonl`,
    `${home}/projects/AGENTS.md`,
  ])("is not routed: %s", (text) => expect(names(text)).toBe(false));
});

describe("a target below a folder with blanks", () => {
  const target = "/Users/me/Library/Mobile Documents/x/opencode.json";

  test.each([
    target,
    "/Users/me/Library//Mobile Documents/x/opencode.json",
    "/Users/me/Library/Mobile Documents/./x/opencode.json",
    "/Users/me/Library/./Mobile Documents/x/opencode.json",
  ])("is routed: %s", (text) =>
    expect(namesTarget([text], [target], "/Users/me")).toBe(true),
  );
});

describe("a home that is only a word", () => {
  const home = "/app";
  const targets = [`${home}/AGENTS.md`, `${home}/opencode.json`];
  const names = (text: string): boolean => namesTarget([text], targets, home);

  test.each([
    `open("web/app/AGENTS.md")`,
    `import x from "@/app/opencode.json"`,
    "x-/app/AGENTS.md",
  ])("is not routed: %s", (text) => expect(names(text)).toBe(false));

  test("a path at the root is routed", () => {
    expect(names(`open("/app/AGENTS.md")`)).toBe(true);
  });
});

describe("a home at the root", () => {
  const names = (text: string): boolean =>
    namesTarget([text], ["/AGENTS.md"], "/");

  test("a path in a folder is not routed", () => {
    expect(names(`open("docs/AGENTS.md")`)).toBe(false);
  });

  test.each([`open("/AGENTS.md")`, "~/AGENTS.md"])("is routed: %s", (text) =>
    expect(names(text)).toBe(true),
  );
});

describe("a home name inside a word with the real home", () => {
  test.each([
    `os.system("cp a backup${homedir()}/AGENTS.md")`,
    `os.system("cp a docs~/AGENTS.md")`,
  ])("is not routed: %s", (body) => expect(asks(python(body))).toBe(false));
});

describe("the common limits", () => {
  const shortPaths = (offset: number, count = 1001): string =>
    Array.from({ length: count }, (_, index) => `"/s${offset + index}"`).join(
      "\n",
    );

  test("an empty list is not routed", () => {
    expect(namesTarget([], [`${homedir()}/AGENTS.md`])).toBe(false);
  });

  test("two scripts over the common length limit are routed", () => {
    const script = "x".repeat(70_000);
    expect(namesTarget([script, script], [])).toBe(true);
    expect(namesTarget([script], [])).toBe(false);
  });

  test("two scripts with too many paths in all are routed", () => {
    expect(namesTarget([shortPaths(0), shortPaths(1001)], [])).toBe(true);
    expect(namesTarget([shortPaths(0)], [])).toBe(false);
  });

  test("paths with too many steps in all are routed", () => {
    const long = (count: number, parents: number): string =>
      Array.from(
        { length: count },
        (_, index) => `"/p${index}${"/..".repeat(parents)}"`,
      ).join("\n");
    const ordinary = (count: number): string =>
      Array.from(
        { length: count },
        (_, index) => `"/p${index}${"/a".repeat(9)}"`,
      ).join("\n");
    expect(namesTarget([long(600, 10)], [])).toBe(true);
    expect(namesTarget([ordinary(1500)], [])).toBe(false);
  });
});

describe("the time of the limits", () => {
  // The fastest of three runs: a busy machine slows down single runs, slow code
  // slows down all of them.
  const timed = (texts: readonly string[], expected: boolean): void => {
    const runs = Array.from({ length: 3 }, () => {
      const started = performance.now();
      expect(namesTarget(texts, [])).toBe(expected);
      return performance.now() - started;
    });
    expect(Math.min(...runs)).toBeLessThan(1000);
  };

  test("25 scripts of 1,990 short paths", () => {
    const script = (offset: number): string =>
      Array.from({ length: 1990 }, (_, index) => `"/s${offset + index}"`).join(
        "\n",
      );
    timed(
      Array.from({ length: 25 }, (_, index) => script(index * 1990)),
      true,
    );
  });

  test("24 paths of 2,000 short steps", () => {
    const paths = Array.from(
      { length: 24 },
      (_, index) => `"/p${index}${"/a".repeat(1999)}"`,
    ).join("\n");
    timed([paths], false);
  });

  test('"$HOME"/ 15,000 times', () => {
    timed([`"$HOME"/`.repeat(15_000)], false);
  });

  test("backslash pairs 60,000 times after ~", () => {
    timed([`~${"\\\\".repeat(60_000)}`], false);
  });

  test("a text of 100,000 slashes", () => {
    timed(["/".repeat(100_000)], true);
  });

  test("a text of 100,000 letters", () => {
    timed(["a".repeat(100_000)], false);
  });
});
