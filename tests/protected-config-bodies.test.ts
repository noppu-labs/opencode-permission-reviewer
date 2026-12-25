import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
import { touchesProtectedConfig } from "../src/modules/review/services/protected-config.ts";
import { request } from "./helpers.ts";

const GLOBAL = join(homedir(), ".config/opencode/permission-reviewer.jsonc");
/** A line of TypeScript that would be a path pattern in shell text. */
const BODY = `const x = \`\${dir}/opencode/a\`;`;

const bash = (
  command: string,
  metadata: object = {},
  patterns = [command],
): ReturnType<typeof request> =>
  request({
    permission: "bash",
    patterns,
    metadata: { command, ...metadata },
    always: [],
  });
const asksFor = (command: string, pending = bash(command)): boolean =>
  touchesProtectedConfig(
    pending,
    GLOBAL,
    ["/srv/project"],
    parseCommand(command),
    "shell",
  );
const asks = (command: string): boolean => asksFor(command);

const doc = (head: string, rest = "", body = BODY): string =>
  `${head} <<'E'\n${body}\nE${rest}`;
/** A command after one that writes `file`. */
const after = (rest: string, file = "a.md"): string =>
  doc(`cat > ${file}`, `\n${rest}`);

describe("text that no shell reads is not taken for a path", () => {
  test.each([
    doc("cat > notes.md"),
    doc("cat >> docs/notes.md"),
    doc("tee -a notes.md"),
    doc("python3 -"),
    doc("cd docs && python3 -"),
    doc("node -"),
    doc("bun -"),
    doc("cat > a.ts", "\nbun a.ts 2>&1 | tail -5"),
    doc("cat > a.ts", "\ntime FLAG=1 bun a.ts; git status --short"),
  ])("%s", (command) => expect(asks(command)).toBe(false));
});

describe("a note beside a script is searched in full", () => {
  const note = doc("cat > b.md");
  const at = (body: string): string => doc("cat > a.py", "", body);
  const split = `os.system("sh b.${"\\"}\nmd")`;

  test.each([
    [
      "after an edit of a word",
      `${note}\n${at('os.system("sh NAME")')}\nsed -i 's/NAME/b.md/' a.py\npython3 a.py`,
    ],
    [
      "after an edit of a character",
      `${note}\n${at('os.system("sh b_md")')}\nsed -i 's/_/./' a.py\npython3 a.py`,
    ],
    [
      "with an escape in the name",
      `${note}\n${at('os.system("sh b\\.md")')}\npython3 a.py`,
    ],
    [
      "with quotes in the name",
      `${note}\n${at("os.system(\"sh 'b'.md\")")}\npython3 a.py`,
    ],
    ["with a line end in the name", `${note}\n${at(split)}\npython3 a.py`],
  ])("is routed: %s", (_, command) => expect(asks(command)).toBe(true));

  test("an edit of a script is not a known one", () => {
    expect(asks(`${note}\nsed -i 's/NAME/b.md/' a.py\npython3 a.py`)).toBe(
      true,
    );
  });
});

describe("a note beside another program is searched in full", () => {
  const note = doc("cat > b.md");
  const program = doc("python3 -", "", "print(1)");

  test.each([
    ["the note comes first", `${note}\n${program}`],
    ["the program comes first", `${program}\n${note}`],
    [
      "a program writes a source file",
      `${note}\n${doc("cat > a.ts", "", "x")}`,
    ],
    ["a printed text comes first", `${doc("cat")}\n${program}`],
    [
      "two programs, the first with the text",
      `${doc("cat > a.ts")}\n${doc("cat > b.ts", "", "x")}`,
    ],
    [
      "two programs, the second with the text",
      `${doc("cat > a.ts", "", "x")}\n${doc("cat > b.ts")}`,
    ],
  ])("is routed: %s", (_, command) => expect(asks(command)).toBe(true));

  test("an edit of another kind of file is not known", () => {
    expect(asks(`${note}\nsed -i 's/x/y/' b.py`)).toBe(true);
  });
});

describe("a here-document without another program stays free", () => {
  test.each([
    `${doc("cat > a.ts")}\nbun a.ts`,
    doc("python3 -"),
    `${doc("cat > a.md", "", "x")}\n${doc("python3 -", "", BODY)}`,
    `${doc("cat > a.md")}\n${doc("cat > b.md", "", "x")}`,
  ])("is not routed: %s", (command) => expect(asks(command)).toBe(false));

  test.each([
    "git add b.md",
    "git commit -m x",
    "bun test",
    "python3 c.py",
    "sed -i 's/x/y/' b.md",
  ])("a note beside %s stays free", (command) =>
    expect(asks(`${doc("cat > b.md")}\n${command}`)).toBe(false),
  );
});

describe("each text is read by itself", () => {
  const OC = ["open", "code"].join("");
  const note = (name: string, body: string): string =>
    doc(`cat > ${name}.md`, "", body);
  const program = doc(
    "python3 -",
    "",
    'import glob, subprocess\nsubprocess.run(["sh", *glob.glob("b*")])',
  );
  const path = `cp x ~/Library/Application\\ Support/../../.con*/${OC}/a`;
  const quoted = `cp x "$HOME/Library/Application Support/../../.con*/${OC}/a"`;
  const caseLine = `case x in x)$D/${OC}/a;; esac`;

  test.each([
    ["an apostrophe and a path with a blank", "don't", path],
    ["a double quote and a quoted path", '5"', quoted],
    ["an open group and a case line", "a/$(", caseLine],
    ["an open backtick and a case line", "`", caseLine],
    ["the control without an open sign", "do not", path],
  ])("both orders ask: %s", (_, first, second) => {
    const a = note("a", first);
    const b = note("b", second);
    expect(asks(`${a}\n${b}\n${program}`)).toBe(true);
    expect(asks(`${b}\n${a}\n${program}`)).toBe(true);
  });

  test("the note alone with the path asks", () => {
    expect(asks(`${note("b", path)}\n${program}`)).toBe(true);
  });

  const firstSource = doc("cat > a.py", "", "# don't");
  const secondSource = doc("cat > b.py", "", path);
  test.each([
    ["a.py then b.py", `${firstSource}\n${secondSource}`],
    ["b.py then a.py", `${secondSource}\n${firstSource}`],
  ])("two source files without another program ask: %s", (_, command) =>
    expect(asks(command)).toBe(true),
  );

  test("two texts that only together give a path stay free", () => {
    const a = note("a", "$(");
    const b = note("b", `)/${OC}/a`);
    expect(asks(`${a}\n${b}\n${doc("python3 -", "", "print(1)")}`)).toBe(false);
  });
});

describe("an edit by sed is known only on a plain note", () => {
  test("a pattern is no plain name", () => {
    expect(asks(`${doc("cat > b.md")}\nsed -i 's/x/y/' *.md`)).toBe(true);
  });

  test("a script is not a note", () => {
    expect(asks(`${doc("cat > a.py")}\nsed -i 's/x/y/' a.py`)).toBe(true);
  });

  test("a note stays free", () => {
    expect(asks(`${doc("cat > a.md")}\nsed -i 's/x/y/' a.md`)).toBe(false);
  });
});

describe("the texts searched beside a program count as one", () => {
  const beside = (bodies: readonly string[]): string =>
    `${bodies
      .map((body, index) => doc(`cat > n${index}.md`, "", body))
      .join("\n")}\n${doc("python3 -", "", "print(1)")}`;
  const words = "word ".repeat(6_000);

  test("five long notes of words ask and four pass", () => {
    const five = Array.from({ length: 5 }, () => words);
    expect(asks(beside(five))).toBe(true);
    expect(asks(beside(five.slice(0, 4)))).toBe(false);
  });

  test("two notes with many paths ask and one passes", () => {
    const paths = (note: number): string =>
      Array.from(
        { length: 1100 },
        (_, index) => `/srv/a${note * 1100 + index}`,
      ).join("\n");
    expect(asks(beside([paths(0), paths(1)]))).toBe(true);
    expect(asks(beside([paths(0)]))).toBe(false);
  });

  const deep = (steps: number, ups: number, k: number): string =>
    `/${k}${"/a".repeat(steps)}${"/a/..".repeat(ups)}`;
  const deepList = (offset: number): string =>
    Array.from({ length: 30 }, (_, k) => deep(1700, 64, k + offset)).join("\n");

  test("two programs with many steps ask in a short time", () => {
    const command = `${doc("python3 -", "", deepList(0))}\n${doc("python3 -", "", deepList(40))}`;
    const started = performance.now();
    expect(asks(command)).toBe(true);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("two programs with fifteen deep paths ask in a short time", () => {
    const fifteen = (offset: number): string =>
      Array.from({ length: 15 }, (_, k) => deep(1700, 64, k + offset)).join(
        "\n",
      );
    const command = `${doc("python3 -", "", fifteen(0))}\n${doc("python3 -", "", fifteen(40))}`;
    const started = performance.now();
    expect(asks(command)).toBe(true);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("five notes with many steps beside a program ask in a short time", () => {
    const notes = Array.from({ length: 5 }, (_, n) => deepList(n * 40));
    const started = performance.now();
    expect(asks(beside(notes))).toBe(true);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("texts that only together nest too deep ask, each alone passes", () => {
    const a = doc("cat > a.md", "", "`$($($(x");
    const b = doc("cat > b.md", "", ")))`");
    const program = doc("python3 -", "", "print(1)");
    expect(asks(`${a}\n${b}\n${program}`)).toBe(true);
    expect(asks(`${a}\n${program}`)).toBe(false);
    expect(asks(`${b}\n${program}`)).toBe(false);
  });

  test.each([
    ["an open backtick", "`"],
    ["an open substitution", "$("],
  ])("a note with %s before or after the note with the text", (_, sign) => {
    const signNote = doc("cat > a.md", "", sign);
    const textNote = doc("cat > b.md");
    const program = doc("python3 -", "", "print(1)");
    expect(asks(`${signNote}\n${textNote}\n${program}`)).toBe(true);
    expect(asks(`${textNote}\n${signNote}\n${program}`)).toBe(true);
  });
});

test("text beside a pattern longer than a path is routed", () => {
  const command = (length: number): string =>
    after(`bun test ${"?".repeat(length)}`);
  expect(asks(command(4096))).toBe(false);
  expect(asks(command(4097))).toBe(true);
});

test("text beside a pattern with many brackets is routed", () => {
  const command = (count: number): string =>
    after(`bun test "${"[".repeat(count)}"`);
  expect(asks(command(16))).toBe(false);
  expect(asks(command(17))).toBe(true);
});

test("text beside many long patterns is routed in a short time", () => {
  const words = Array(24)
    .fill(`"${"[[.".repeat(1365)}"`)
    .join(" ");
  const started = performance.now();
  expect(asks(after(`bun test ${words}`))).toBe(true);
  expect(performance.now() - started).toBeLessThan(2000);
});

test("text beside a very long pattern is routed in a short time", () => {
  const started = performance.now();
  expect(asks(after(`bun test "${"[".repeat(40_000)}"`))).toBe(true);
  expect(performance.now() - started).toBeLessThan(2000);
});

/** A command that writes `count` files, the first with a path pattern in it. */
const notes = (count: number): string =>
  Array.from({ length: count }, (_, index) =>
    doc(`cat > a${index}.md`, "", index === 0 ? BODY : "x"),
  ).join("\n");

const tee = (count: number): string =>
  `tee ${Array.from({ length: count }, (_, index) => `a${index}.md`).join(" ")}`;

test("a command that writes very many files is routed", () => {
  expect(asks(notes(20))).toBe(false);
  expect(asks(notes(21))).toBe(true);
  expect(asks(doc(tee(20)))).toBe(false);
  expect(asks(doc(tee(21)))).toBe(true);
});

test.each([
  ["here-documents", notes(190)],
  ["files of one here-document", doc(tee(190))],
])("very many %s are read in a short time", (_, command) => {
  const word = "[[.".repeat(8).padEnd(32, "a");
  const words = Array(3000).fill(word).join(" ");
  const started = performance.now();
  expect(asks(`${command}\nbun test ${words}`)).toBe(true);
  expect(performance.now() - started).toBeLessThan(2000);
});

describe("text that a shell may read is routed", () => {
  test.each([
    doc("bash"),
    doc("sh -s"),
    doc("fish"),
    doc("ssh host"),
    doc("source /dev/stdin"),
    doc("mytool"),
    doc("sudo tee a.md"),
    `cat <<'E' | bash\n${BODY}\nE`,
    doc("cat > a.sh"),
    doc("cat > run"),
    doc("cat > package.json"),
    after("bash a.md"),
    after(". ./a.md"),
    after("chmod +x a.py && ./a.py", "a.py"),
    after("mytool a.md"),
    after("make -f a.md"),
    after("cp a.md b"),
    after("$x a.md"),
    after("python3 -c \"run('a.md')\""),
    `cat > a.md <<E\n${BODY}\nE`,
    `cat > a.md <<'E'\n${BODY}`,
    `x=$(cat <<'E'\n${BODY}\nE\n)`,
    `${doc("cat > a.md")}\n${doc("bash")}`,
    after("mytool $X/opencode/a"),
    `cat > a.md <<'E'\r\n${BODY}\r\nE\r\nbash a.md`,
    `${doc("cat > a.ts")}\n${doc("cat > b.md")}`,
  ])("%s", (command) => expect(asks(command)).toBe(true));
});

test.each([
  doc("cat > notes.md", "", "see ~/.config/opencode/a"),
  doc("python3 -", "", "open('/x/.config/opencode/a')"),
  doc("cat > ~/.config/opencode/a.md", "", "x"),
  doc("cd ~ && cat > AGENTS.md", "", "x"),
])("the config's name and a write to it still count: %s", (command) =>
  expect(asks(command)).toBe(true),
);

test("the text after the real end of a here-document is read", () => {
  expect(asks("cat > a.md <<'E'\nx\nE\nmytool $X/opencode/a")).toBe(true);
  expect(asks("cat > a.md <<'E'\nx\n E\nE\nmytool $X/opencode/a")).toBe(true);
  expect(asks("cat > a.md <<'E'\nx\nE \nE\nmytool $X/opencode/a")).toBe(true);
});

describe("a command with another input beside its here-document", () => {
  const second = `<<'F'\n${BODY}\nF`;
  const note = doc("cat > a.md", "", "x");
  test.each([
    `cat a.md | python3 - ${second}`,
    `cat a.md |\npython3 - ${second}`,
    `cat a.md | node ${second}`,
    `cat a.md | cat > b.py ${second}\npython3 b.py`,
    `cat a.md | tee b.py ${second}`,
    `python3 - < c.md ${second}`,
    `python3 - <<< x ${second}`,
    `python3 - <> a.md ${second}`,
    `python3 - <&3 ${second}`,
    `python3 - a.md ${second}`,
    `cat a.md - > b.py ${second}`,
  ])("is routed: %s", (rest) => expect(asks(`${note}\n${rest}`)).toBe(true));

  test("a pipe or a second here-document is routed", () => {
    expect(asks(doc("ls | cat > a.md"))).toBe(true);
    expect(asks(`cat > a.md <<'E' <<'F'\n${BODY}\nE\nx\nF`)).toBe(true);
    expect(asks(`ls | head -5\n${doc("cat > a.md")}`)).toBe(false);
  });
});

describe("where the reader sends the text", () => {
  test.each([
    doc("cat"),
    doc("cat -"),
    `python3 - <<'E' | head -5\n${BODY}\nE`,
    `cat <<'E' > a.md 2>/dev/null\n${BODY}\nE`,
    `cat > a.md <<-'E'\n${BODY}\n\tE`,
  ])("is known: %s", (command) => expect(asks(command)).toBe(false));

  test.each([
    `cat <<'E' | mytool\n${BODY}\nE`,
    `cat <<'E'|mytool\n${BODY}\nE`,
    `cat <<'E' | python3 -\n${BODY}\nE`,
    `cat > a.md <<'E' | mytool\n${BODY}\nE`,
    `tee a.md <<'E' | mytool\n${BODY}\nE`,
    `python3 - <<'E' | mytool\n${BODY}\nE`,
    `{ ${doc("cat")}\n} | mytool`,
    `(${doc("tee a.md")}\n) | mytool`,
    `for i in 1; do ${doc("cat")}\ndone > b`,
    `if true; then\n${doc("cat > a.md")}\nfi`,
    `exec > b\n${doc("cat")}`,
    `cat <<'E' > 1\n${BODY}\nE`,
    `cat <<'E' $(x) > b\n${BODY}\nE`,
    `{ cat {fd}> a.md <<'E'\n${BODY}\nE\n} | mytool`,
    doc("PATH=d; python3 -"),
    doc("PATH=d python3 -"),
    doc("python3 -c 'run(input())'"),
    doc("python3 tool.py"),
    doc("bun run sh"),
    `python3 - 3<<'E'\n${BODY}\nE`,
    `cat $[1<<'E']\n${BODY}\nE`,
    `python3 - "<<$X/opencode/a"<<'E'\nx\nE`,
  ])("is not known: %s", (command) => expect(asks(command)).toBe(true));
});

describe("a command beside a written file", () => {
  test.each([
    after("bun run ./a.ts --all", "a.ts"),
    after("bun test d/a.ts", "d/a.ts"),
    after("node a.mjs b", "a.mjs"),
    after("python3 a.py 2>&1 | tail -3", "a.py"),
    after("python3 b.py x"),
    after("cat a.md"),
    after("grep -n x a.md 2>/dev/null | head -5"),
    after('grep -n "^export function" b.ts'),
    after("wc -l *.md"),
    after("git diff a.md"),
    after("sed -i '' '/^x$/d' a.md"),
    after("sed -i 's/x/y/g' a.md"),
    after("sed -i 3d a.md"),
    after("git add a.md && git commit -m x"),
    after("git rm --cached a.md"),
    after("rm -f a.md"),
    after("N=60 DEBUG=1 python3 b.py"),
    after("CI=true bun b.ts"),
  ])("is known: %s", (command) => expect(asks(command)).toBe(false));

  test.each([
    after("cat a.md | mytool"),
    after("cat a.md > b"),
    after("cat a.md | tee b"),
    after("{ cat a.md; } | mytool"),
    after("head -1 a.md | while read l; do mytool; done"),
    after("exec > b; cat a.md"),
    after("sed -n '1e' a.md"),
    after("sed -i '1w b' a.md"),
    after("sed -i 's/x/y/e' a.md"),
    after("sed -i s/x/y/ a.md b"),
    after("sed -i s/x/y/ run a.md"),
    after("bun exec a.ts", "a.ts"),
    after("bun a.md"),
    after("bun a.py", "a.py"),
    after("node --require ./a.ts x", "a.ts"),
    after("PATH=d bun a.ts", "a.ts"),
    after("ENV=a.ts bun a.ts", "a.ts"),
    after("PATH=1 bun a.ts", "a.ts"),
    after("AR=x python3 setup.py build"),
    after("LDSHARED=x python3 setup.py build"),
    after("N=1 AR=x python3 setup.py build"),
    after("LEVEL=low python3 b.py"),
    after("PATH=d; cat a.md"),
    after("export PATH=d; cat a.md"),
    after("FLAG=1 mytool"),
    after("rg --pre ./a.md x"),
    after("git mv a.md b"),
    after("git -c core.hooksPath=. commit a.md"),
    after("git config diff.external ./t; git diff a.md"),
    after("cd d; git diff a.md"),
    after("git commit -F a.md"),
    after("git commit -F a.md; git log -1 --format=%B > b"),
    after("git commit -F a.md | mytool"),
    after("echo x >> .git/config; git diff a.md"),
    after("sed -i 's/x/. a.md/' run"),
    after("mytool [[:alnum:]].md"),
    after("mytool <0-9>.md", "1.md"),
    after("cp -r d e", "d/a.md"),
    after("read PATH < f; bun a.ts", "a.ts"),
    after("for PATH in d; do bun a.ts; done", "a.ts"),
    after("autoload bun; bun a.ts", "a.ts"),
    after("commands[bun]=x; bun a.ts", "a.ts"),
    after("read x < a.md; rm $x"),
    after("x=$(cat a.md)"),
    after('bun a.ts "$(cat a.ts)"', "a.ts"),
    after("b=a.md; mytool $b"),
    after("mytool $X.md"),
    after("mytool ?.md"),
    after("mytool {a,b}.md"),
    after("mytool {d/a,b}.md", "d/a.md"),
    after("mytool d/*", "d/a.md"),
    after("mytool A.MD"),
    after("mytool < a.md"),
    after("./a.md"),
    after("[ -f a.md ] && ./a.md"),
    after("./a*"),
    after("f() { mytool; }; f"),
    after("env mytool"),
    after("find . -type f -exec mytool +"),
    after("grep -rh '' d > b; ./b", "d/a.md"),
    after("command grep -rh '' d > b", "d/a.md"),
    after("bun a.ts > b; ./b", "a.ts"),
    after("bun a.ts | tee b", "a.ts"),
    after("biome check d", "d/a.ts"),
    after("mytool *.txt"),
    after("mytool; ls | mytool"),
    after("make"),
  ])("is not known: %s", (command) => expect(asks(command)).toBe(true));
});

describe("a project command beside a written file", () => {
  const COMMANDS = [
    "bun test",
    "git commit -m x",
    "mkdir -p d",
    "npm run lint",
    "pnpm test",
    "yarn run build",
    "npx tsc --noEmit",
    "pnpm exec vitest run",
    "bunx biome check --write src",
    "pytest -q",
    "uv run pytest tests",
    "ruff check",
    "cargo clippy",
    "go vet ./...",
  ];
  test.each([
    ...COMMANDS,
    "bun run lint",
    "bun test tests/x*.test.ts",
    "go test -v -race ./...",
    "cargo build --release --workspace",
    'git commit -m "fix(x): y"',
    "git commit -m 'fix: add (optional) {x}'",
    "git commit --fixup HEAD~1",
  ])("that does not name it is known: %s", (command) =>
    expect(asks(after(`${command} 2>&1 | tail -3`))).toBe(false),
  );
  test.each(COMMANDS)("that names it is not: %s", (command) => {
    expect(asks(after(`${command} a.md`))).toBe(true);
    expect(asks(after(`${command} < a.md`))).toBe(true);
  });
  test.each([
    "npx mytool",
    "npm exec mytool",
    "bunx --package x tsc",
    "bun run lint x",
    "yarn run lint x",
    "npm run lint -- x",
    "pnpm test x",
    "go test -run x",
    "cargo test --test x",
    "npx 'tsc x'",
    'git commit -m "see a.md"',
    "git commit *~b.md",
    "PAGER=x bun test",
    "npm test > b",
    "ls | npm test",
    'npm test "$X"',
    "go generate",
    "go test -exec 'mytool x'",
    'go build "-toolexec" mytool',
    "go build -ldflags '-extld=mytool'",
    "cargo test --config mytool",
    "cargo run",
    "uv run mytool",
  ])("in another form is not: %s", (command) =>
    expect(asks(after(command))).toBe(true),
  );
});

describe("a written file is looked for in every word", () => {
  const two = (head: string, script = BODY): string =>
    `${doc("cat > a.md", "", "x")}\n${doc(head, "", script)}`;

  test.each([
    after("node c.js < a.md"),
    after("python3 c.py ./a.md 2>&1 | tail -3"),
    `${two("cat > b.py")}\npython3 b.py a.md`,
    `${two("cat > b.py")}\npython3 b.py *.md`,
    after("ls a.md; python3 b.py $_"),
  ])("of a program: %s", (command) => expect(asks(command)).toBe(true));

  test.each([
    two("python3 - a.md"),
    two("node - ./a.md"),
    two("bun - *.md"),
    two("python3 - $_"),
  ])("of a program with its own here-document: %s", (command) =>
    expect(asks(command)).toBe(true),
  );

  test.each([
    after("bun test d{/a,/b}.md", "d/a.md"),
    after("bun test ^b.md"),
    after("bun test a.mm#d"),
    after("bun test *~b.md"),
    after("bun test '(a|b).md'"),
  ])("with a group or a sign of zsh: %s", (command) =>
    expect(asks(command)).toBe(true),
  );

  test("of a script", () => {
    const python = (script: string): boolean =>
      asks(two("python3 -", `${BODY}\n${script}`));
    expect(python("os.system('mytool a.md')")).toBe(true);
    expect(python("create_subprocess_shell('./a.md')")).toBe(true);
    expect(python("os.posix_spawn('./a.md', [], {})")).toBe(true);
    expect(python("print(open('a.md').read())")).toBe(true);
    expect(python("print(open('b.md').read())")).toBe(false);
  });
});

test("the other fields of the request are still read", () => {
  const command = doc("cat > a.md", "", `${BODY} $X/opencode`);
  const fields = { workdir: "$X/opencode" };
  expect(asksFor(command, bash(command, fields))).toBe(true);
  expect(asksFor(command, bash(command, {}, ["$Y/opencode/a"]))).toBe(true);
  expect(asksFor(command, bash(command, {}, [command, BODY]))).toBe(false);
});

describe("only a delimiter written as a plain quoted word is known", () => {
  const written = (word: string, end = "E", file = "a.md"): string =>
    `cat > ${file} <<${word}\n${BODY}\n${end}\nls`;

  test.each(["'E'", '"E"', "\\E", "-'E'"])("%j", (word) =>
    expect(asks(written(word))).toBe(false),
  );

  test.each([
    ["E", "E"],
    ["-E", "E"],
    [" 'E'", "E"],
    ["- 'E'", "E"],
    ["'E''F'", "EF"],
    ["E'F'", "EF"],
    ["'E'F", "EF"],
    ["\\E\\F", "EF"],
    ["''E", "E"],
    ["'E-F'", "E-F"],
  ])("another one is routed: %j", (word, end) =>
    expect(asks(written(word, end))).toBe(true),
  );

  test("each here-document of a line and of a command counts", () => {
    const two = (first: string, second: string): string =>
      `cat > a.md <<${first}; cat > b.md <<${second}\n${BODY}\nE\n${BODY}\nF`;
    expect(asks(two("'E'", "'F'"))).toBe(false);
    expect(asks(two("'E'", "''F"))).toBe(true);
    expect(asks(`${written("'E'")}\n${written('"E"', "E", "b.md")}`)).toBe(
      false,
    );
    expect(asks(`${written("'E'")}\n${written("''E")}`)).toBe(true);
  });

  test.each([
    `cat > a.md <<'E' && \\\npython3 - <<F\ntext\nE\npython3 - <<'F'\n${BODY}\nF`,
    `cat > a.md <<'E' && \\\npython3 - <<''F\ntext\nE\npython3 - <<'F'\n${BODY}\nF`,
    `cat > a.md <<'E' && git commit -m '\n' \\\n&& ls\n${BODY}\nE`,
  ])("a start line that goes on is routed: %j", (command) =>
    expect(asks(command)).toBe(true),
  );

  test("the text itself may hold such words", () => {
    const body = `1 << 2\ncat <<''E\n E\n${BODY}`;
    expect(asks(doc("cat > a.md", "\nls", body))).toBe(false);
  });
});

describe("a file written twice in one line", () => {
  const note = doc("cat > a.md", "", "x");

  test.each(["python3 - >> a.md", "python3 - 2>> a.md", "node - 2>> a.md"])(
    "is routed: %s",
    (head) => {
      expect(asks(`${note}\n${doc(head, "", BODY)}`)).toBe(true);
    },
  );

  test("a tee beside a script that is started is routed", () => {
    const command = [
      note,
      doc("tee -a a.md b.py", "", BODY),
      "python3 b.py",
    ].join("\n");
    expect(asks(command)).toBe(true);
  });

  test.each(["a.md", "./a.md", "A.md", "x/a.md"])(
    "another writer of %s is routed",
    (file) => {
      expect(
        asks(`${doc("cat > a.md")}\n${doc(`cat >> ${file}`, "", "x")}`),
      ).toBe(true);
    },
  );

  test.each([
    `${doc("cat > a.md")}\n${doc("cat > b.md", "", "x")}`,
    doc("cat > a.md", "", `${BODY}\nsee a.md`),
    doc("cat > a.ts", "\nbun a.ts"),
    doc("python3 -"),
  ])("stays free: %s", (command) => expect(asks(command)).toBe(false));
});

describe("a script that names a file written in the same line", () => {
  test.each([
    doc("cat > a.py", "", `${BODY}\nprint(open("a.py").read())`),
    doc("tee a.md b.py", "", `${BODY}\nprint(open("a.md").read())`),
  ])("is routed: %s", (command) => expect(asks(command)).toBe(true));
});
