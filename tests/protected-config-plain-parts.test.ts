import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
import { touchesProtectedConfig } from "../src/modules/review/services/protected-config.ts";
import { hasPlainParts } from "../src/modules/review/services/protected-config-plain-parts.ts";
import { request } from "./helpers.ts";

const GLOBAL = join(homedir(), ".config/opencode/permission-reviewer.jsonc");
/** A here-document with a line that would be a path pattern in shell text. */
const NOTE = "cat > a.md <<'E'\nx $X/opencode/b\nE";

const asks = (command: string): boolean =>
  touchesProtectedConfig(
    request({
      permission: "bash",
      patterns: [command],
      metadata: { command },
      always: [],
    }),
    GLOBAL,
    ["/srv/project"],
    parseCommand(command),
    "shell",
  );

describe("a here-document beside plain parts is left out", () => {
  test.each([
    "ls",
    "ls -la src/a.ts tests/ü.ts ~/x @a/b a=b 50% a+b a,b",
    "ls *.md src/?.ts",
    "cd src && ls || pwd; ls",
    "ls | head -5 | wc -l",
    "ls a 2>/dev/null; ls 2>&1 | tail -3",
    "ls > /dev/null 2>&1",
    "wc -l < b.txt",
    "bun test tests/a*.test.ts",
    "grep -n 'a|b(c)$' b.ts",
    'grep -nE "^\\(fail|pass$|fail$" b.ts',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'echo "$A and ${B} a\\"b"',
    "git add a.md && git commit -m 'one\n\ntwo'",
  ])("%s", (line) => {
    expect(hasPlainParts(line)).toBe(true);
    expect(asks(`${line}\n${NOTE}`)).toBe(false);
    expect(asks(`${NOTE}\n${line}`)).toBe(false);
  });
});

describe("a here-document beside any other part is searched", () => {
  test.each([
    "ls &> b",
    "ls &>> b",
    "ls >& b",
    "ls >| b",
    "ls >! b",
    "ls >>| b",
    "ls >&| b",
    "ls 2>&| b",
    "ls <> b",
    "ls <>; ls",
    "ls >; ls",
    "ls 1> b",
    "ls 3> b",
    "ls 10> b",
    "ls 3>&1",
    "ls 2>&1-",
    "ls 2>&2",
    "ls >\nb",
    "ls a>b",
    "ls <<< a",
    "ls & ls",
    "ls |& ls",
    "ls ;; ls",
    "ls ;& ls",
    "ls ||| ls",
    "ls \\\n a",
    "ls \\\r",
    "ls a\\ b",
    "ls a\rb",
    "ls 'a\rb'",
    "ls a\u00a0b",
    "ls a\vb",
    "ls $'a\\'b'",
    'ls $"a"',
    "ls $A",
    "ls $(ls)",
    "ls `ls`",
    'ls "$(ls)"',
    'ls "`ls`"',
    'ls "$[1]"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'ls "${A:-b}"',
    'ls "a\\\nb"',
    "(ls)",
    "{ ls; }",
    "ls {a,b}",
    "ls [ab]",
    "ls !(a)",
    "ls ^a",
    "ls # a",
    "ls 'a",
    'ls "a',
  ])("%j", (line) => {
    expect(hasPlainParts(line)).toBe(false);
    expect(asks(`${line}\n${NOTE}`)).toBe(true);
  });

  test.each([
    "cat &> a.md sh <<'E'",
    "python3 - &> b.md sh <<'E'",
    "cat 0<<'E'",
    "cat a<<'E'",
    "cat <<'E'>a.md",
    "cat <\\\n<'E'",
    "cat <<\\\n'E'",
  ])("on the line of its operator: %j", (line) =>
    expect(asks(`${line}\nx $X/opencode/b\nE`)).toBe(true),
  );
});

test.each([
  ["words", "a ".repeat(50_000)],
  ["one word", `${"a".repeat(100_000)}&`],
  ["quoted texts", `${"'a'".repeat(33_000)}(`],
  ["names", `"${"$abcdefghijkl ".repeat(7000)}`],
  ["names in braces", `"${"$".concat("{abcdefgh}").repeat(9000)}"(`],
  ["backslashes", `"${"\\a".repeat(50_000)}`],
  ["redirections", "> a ".repeat(25_000)],
])("a long command of %s takes a short time", (_name, text) => {
  const started = performance.now();
  hasPlainParts(text);
  expect(performance.now() - started).toBeLessThan(1000);
});
