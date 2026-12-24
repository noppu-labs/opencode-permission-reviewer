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
      expect(asks(`${note}\n${python("print(1)")}`)).toBe(false);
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

test("a script that starts a written file and prints into a note is routed", () => {
  const body = `const x = \`\${dir}/opencode/a\`;`;
  const start = 'subprocess.run(["sh", "a.ts"])';
  const command = `${doc("cat > a.ts", body)}\n${doc("python3 - > a.txt", start)}`;
  expect(asks(command)).toBe(true);
});
