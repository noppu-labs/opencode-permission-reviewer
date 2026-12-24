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
    `${doc("cat > a.ts")}\n${doc("cat > b.md")}`,
  ])("%s", (command) => expect(asks(command)).toBe(false));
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
    doc("cat > a.md", "\nbash a.md"),
    doc("cat > a.md", "\n. ./a.md"),
    doc("cat > a.py", "\nchmod +x a.py && ./a.py"),
    doc("cat > a.md", "\nmytool a.md"),
    doc("cat > a.md", "\nmake -f a.md"),
    doc("cat > a.md", "\ncp a.md b"),
    doc("cat > a.md", "\n$x a.md"),
    doc("cat > a.md", "\npython3 -c \"run('a.md')\""),
    `cat > a.md <<E\n${BODY}\nE`,
    `cat > a.md <<'E'\n${BODY}`,
    `x=$(cat <<'E'\n${BODY}\nE\n)`,
    `${doc("cat > a.md")}\n${doc("bash")}`,
    doc("cat > a.md", "\nmytool $X/opencode/a"),
    `cat > a.md <<'E'\r\n${BODY}\r\nE\r\nbash a.md`,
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

describe("where the reader sends the text", () => {
  test.each([
    doc("cat"),
    doc("cat -"),
    `python3 - <<'E' | head -5\n${BODY}\nE`,
    `python3 - <<'E' | mytool\n${BODY}\nE`,
    `cat <<'E' > a.md 2>/dev/null\n${BODY}\nE`,
    `if true; then\n${doc("cat > a.md")}\nfi`,
    `cat > a.md <<-'E'\n${BODY}\n\tE`,
  ])("is known: %s", (command) => expect(asks(command)).toBe(false));

  test.each([
    `cat <<'E' | mytool\n${BODY}\nE`,
    `cat <<'E'|mytool\n${BODY}\nE`,
    `cat <<'E' | python3 -\n${BODY}\nE`,
    `cat > a.md <<'E' | mytool\n${BODY}\nE`,
    `tee a.md <<'E' | mytool\n${BODY}\nE`,
    `{ ${doc("cat")}\n} | mytool`,
    `(${doc("tee a.md")}\n) | mytool`,
    `for i in 1; do ${doc("cat")}\ndone > b`,
    `exec > b\n${doc("cat")}`,
    `cat <<'E' > 1\n${BODY}\nE`,
    `cat <<'E' $(x) > b\n${BODY}\nE`,
    `{ cat {fd}> a.md <<'E'\n${BODY}\nE\n} | mytool`,
    doc("PATH=d; python3 -"),
    doc("python3 -c 'run(input())'"),
    doc("python3 tool.py"),
    doc("bun run sh"),
    `python3 - 3<<'E'\n${BODY}\nE`,
    `cat $[1<<'E']\n${BODY}\nE`,
    `python3 - "<<$X/opencode/a"<<'E'\nx\nE`,
  ])("may be a shell: %s", (command) => expect(asks(command)).toBe(true));
});

describe("a command that names the written file", () => {
  const after = (rest: string, file = "a.md"): string =>
    doc(`cat > ${file}`, `\n${rest}`);

  test.each([
    after("bun run ./a.ts --all", "a.ts"),
    after("bun test d/a.ts", "d/a.ts"),
    after("node a.mjs b", "a.mjs"),
    after("python3 a.py 2>&1 | tail -3", "a.py"),
    after("cat a.md"),
    after("grep -n x a.md 2>/dev/null | head -5"),
    after("wc -l *.md"),
    after("git diff a.md"),
    after("sed -i '' '/^x$/d' a.md"),
    after("sed -i 's/x/y/g' a.md"),
    after("sed -i 3d a.md"),
    after("git add a.md && git commit -F a.md"),
    after("git rm --cached a.md"),
    after("rm -f a.md"),
    after("biome check d", "d/a.ts"),
    after("mytool *.txt"),
    after("mytool; ls | mytool"),
  ])("does not run it: %s", (command) => expect(asks(command)).toBe(false));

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
    after("PATH=d; cat a.md"),
    after("export PATH=d; cat a.md"),
    after("rg --pre ./a.md x"),
    after("git mv a.md b"),
    after("git -c core.hooksPath=. commit a.md"),
    after("git config diff.external ./t; git diff a.md"),
    after("cd d; git diff a.md"),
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
  ])("may run it: %s", (command) => expect(asks(command)).toBe(true));
});

test("a script that names another written file", () => {
  const two = (script: string): string =>
    `${doc("cat > a.md")}\n${doc("python3 -", "", script)}`;
  expect(asks(two("print(open('a.md').read())"))).toBe(false);
  expect(asks(two("os.system('mytool a.md')"))).toBe(true);
});

test("a word of shell syntax in a pattern for grep is only text", () => {
  const command = doc("cat > a.md", '\ngrep -n "^export function" b.ts');
  expect(asks(command)).toBe(false);
});

test("the other fields of the request are still read", () => {
  const command = doc("cat > a.md", "", `${BODY} $X/opencode`);
  const fields = { workdir: "$X/opencode" };
  expect(asksFor(command, bash(command, fields))).toBe(true);
  expect(asksFor(command, bash(command, {}, ["$Y/opencode/a"]))).toBe(true);
  expect(asksFor(command, bash(command, {}, [command, BODY]))).toBe(false);
});
