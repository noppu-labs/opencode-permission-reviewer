import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
import { touchesProtectedConfig } from "../src/modules/review/services/protected-config.ts";
import { textReaches } from "../src/modules/review/services/protected-config-text.ts";
import { request } from "./helpers.ts";

const GLOBAL = join(homedir(), ".config/opencode/permission-reviewer.jsonc");

type Pending = ReturnType<typeof request>;

const bash = (command: string): Pending =>
  request({
    permission: "bash",
    patterns: [command],
    metadata: { command },
    always: [],
  });
const asks = (command: string, file = GLOBAL): boolean =>
  touchesProtectedConfig(
    bash(command),
    file,
    ["/srv/project"],
    parseCommand(command),
    "shell",
  );

describe("a quoted text with blanks is not read as one path", () => {
  test.each([
    'F="$(echo src/a-*.ts) $(echo tests/b*.ts)"; mytool $F',
    'for s in 1 2; do echo "$s old: $(bun $D/x.ts $s | tail -1)"; done',
    'echo "$m $s new: $(bun lib/x.ts | tail -1)" >> out.txt',
    'mytool "$s: `mytool lib/x.ts` and $(echo $(mytool lib/y.ts))"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'mytool "$s ${A:-x} $(mytool lib/x.ts)"',
    'mytool "$s\n$(mytool lib/x.ts)\r\n\t$(mytool lib/y.ts)"',
    'mytool "$s isn\'t in $(mytool lib/x.ts)"',
    'mytool "$s, e.g. $(mytool lib/x.ts)" && mytool "$s, e.g. $(mytool lib/x.ts)"',
  ])("%s", (command) => expect(asks(command)).toBe(false));
});

test("a long text is read up to a number of different words", () => {
  // Each word counts twice, alone and with the blank after it.
  const long = (length: number, word: (index: number) => string): string =>
    `mytool "$s ${Array.from({ length }, (_, index) => word(index)).join(" ")} $(mytool lib/x.ts)"`;
  expect(asks(long(998, String))).toBe(false);
  expect(asks(long(999, String))).toBe(true);
  expect(asks(long(2001, () => "y"))).toBe(false);
});

test("a quoted text longer than a path is routed", () => {
  const long = (length: number): string => {
    const text = `$s $(mytool lib/x.ts) ${"word ".repeat(1000)}`;
    return `mytool "${text.slice(0, length)}"`;
  };
  expect(asks(long(4000))).toBe(false);
  expect(asks(long(4097))).toBe(true);
});

describe("each piece of a quoted text is still read", () => {
  test.each([
    'F="a $X/opencode/b"; mytool $F',
    'mytool "$(echo a) $(echo ~/.c?nfig/opencode/b)"',
    'mytool "a ~/.config/opencode/b"',
    'bash -c "cp a $X/opencode/b"',
    'cp a "$X/opencode/my agent.md"',
    'cp a "$X$(echo /opencode/my) agent.md"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'cp a "${X:- }$(echo /opencode/my) agent.md"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "bash -c '$A \"${X:- }\"$(echo /opencode/b)'",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "sh -c \"$A ''${X:- }$(echo /opencode/b)\"",
    'cp a "$(printf %s%s $X $(echo /opencode/my)) agent.md"',
    'cp a "$(printf %s%s $X $(echo /opencode/my)),b c"',
    'cp a "$(printf %s%s $X $(echo /opencode/my))=b c"',
    "echo '`'; sh -c \"$A a=$X$(echo `echo /opencode/b`) c\"",
    "echo '`'; sh -c \"$A a;$X$(echo `echo /opencode/b`) c\"",
    "echo '`'; cp a \"$X$(echo `echo /opencode/my`) agent.md\"",
  ])("%s", (command) => expect(asks(command)).toBe(true));
});

describe("a text that may still be a path is read as one", () => {
  test.each([
    ["a variable", "cp a $TMPDIR/opencode/b"],
    ["a parent step", 'cp a "$X y/../opencode/b"'],
    ["a parent step in a substitution", 'cp a "$X $(echo /../$Y/b)"'],
    ["a parent step with quotes in it", "cp a \"$X $(echo /.'.'/$Y/b)\""],
    ["a dot before a pattern", 'cp a "$X y$(echo /.?/opencode/b)"'],
    [
      "a dot before the end of a group",
      'cp a "$X y$(echo /.)$(echo ./opencode/b)"',
    ],
    [
      "two dots with a blank after each",
      'cp a "$X y$(echo /. )$(echo . )$(echo /$Y/b)"',
    ],
    ["dots after variables", 'cp a "$X y$(printf %s /$A. $A. /$Y/b)"'],
    [
      "a dot after a printed value",
      'cp a "$X y$(printf %s. / $A)$(echo /$Y/b)"',
    ],
    [
      "dots after a longer format",
      'cp a "$X y$(printf /%-s. $A)$(printf %-s. $A)$(echo /opencode/b)"',
    ],
    ["a slash outside", 'cp a "$X y/$Z"'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    ["a slash after the quotes", 'cp a "${X} "/opencode/b'],
    ["a brace group", "cp a $X{\\ ,}/opencode/b"],
    ["a character class", 'cp a $X/[" "o]pencode/b'],
    ["a brace group, no slash", 'cp a $X{" ",}"$(echo /opencode/b)"'],
    ["a character class, no slash", 'cp a $X[" "a]"$(echo /opencode/b)"'],
    ["a modifier", 'cp a "$X:s, ,,$(echo /opencode/b)"'],
    ["another modifier", 'cp a "$X:&:s, ,,$(echo /opencode/b)"'],
    ["a subscript", 'cp a "$X[1, 9]$(echo /opencode/b)"'],
    ["a blank only inside", 'cp a "$(echo a b)/opencode/c"'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    ["a blank only in a default", 'cp a "${X:-a b}/opencode/c"'],
    ["a subshell", 'cp a "$X y$( (true); echo z$(echo /opencode/b))"'],
    ["an odd backtick", 'cp a "$X y$(echo /opencode/b)`"'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    ["deep groups", 'cp a "$X y${A:-${B:-${C:-${D:-${E:-/opencode/b}}}}}"'],
  ])("%s: %s", (_, command) => expect(asks(command)).toBe(true));
});

describe("a text whose groups do not end where they seem to is read as one", () => {
  test.each([
    ["quotes", "cp a \"$X$(echo ')' '$(' >&2; echo /opencode/b)\""],
    ["quoted backticks", "cp a \"$X`echo '`' '`' >&2; echo /opencode/b`\""],
    ["backslashes", 'cp a "$X$(echo \\) \\$\\( >&2; echo /opencode/b)"'],
    [
      "quotes beside a backslash",
      "cp a \"$X$(echo \\) \\$''\\( >&2; echo /opencode/b)\"",
    ],
    [
      "a backslash in a nested command",
      'bash -c \'$A "$X$(echo \\) "\\$(" >&2; echo /opencode/b)"\'',
    ],
    [
      "backticks with backslashes",
      'cp a "$X`echo \\` \\` >&2; echo /opencode/b`"',
    ],
    ["a comment", 'cp a "$X$(echo # ) $(\necho /opencode/b)"'],
    [
      "a comment in a case",
      'cp a "$X$(case a in a) true # $(\nesac; echo /opencode/b)"',
    ],
    ["a quoted dollar", 'cp a "$X$(echo \\) "$"\\( >&2; echo /opencode/b)"'],
    [
      "quotes in a default",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
      'cp a "$X$(echo \\) a"${Y%${Z}\'$(\'}" >&2; echo /opencode/b)}"',
    ],
    ["an escape in a string", 'cp a "$X"$\'\\0 \'"$(echo /opencode/b)"'],
    [
      "a word that is also quoted as a whole",
      'cp a "$X$(echo \\) \\$\\( >&2; echo /opencode/b)"; echo "$X$(echo ) $( >&2; echo /opencode/b)"',
    ],
    [
      "a line that goes on after a string of two lines",
      'echo "a\\\\\n"; cp a "$X$(echo \\) \\$\\( \\\n>&2; echo /opencode/b)"',
    ],
    [
      "a word that overlaps the one before",
      'cp a ""$X$(: a ) c$(: b; echo /opencode/b) $X"$(: a \\) c\\$\\(: b; echo /opencode/b) $X"',
    ],
    [
      "a here-document in a case",
      "cp a \"$X$(case a in a) cat <<'E' >&2\n$(\nE\nesac; echo /opencode/b)\"",
    ],
    [
      "quotes in a group in braces",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
      "cp a \"$X${ echo } 'x${' >&2; echo /opencode/b; }\"",
    ],
    ["a here-document", "cp a \"$X$(cat <<'E'\n) $(\nE\necho /opencode/b)\""],
  ])("%s: %s", (_, command) => expect(asks(command)).toBe(true));
});

test("a piece is read without the blank after it", () => {
  const reaches = (text: string): boolean =>
    textReaches(text, ["/srv"], ["/srv/conf"], true);
  expect(reaches('mytool "c?nf b$(echo /x)"')).toBe(true);
  expect(reaches('mytool "c?n b$(echo /x)"')).toBe(false);
});

test("a message with an empty default is not routed", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
  expect(asks('echo "see ${A:- }$(mytool lib/opencode/x)"')).toBe(false);
});

test("the path of a file tool is read as one", () => {
  const edit = (path: string): boolean =>
    touchesProtectedConfig(
      request({
        permission: "edit",
        patterns: [path],
        metadata: { filepath: path },
        always: [],
      }),
      GLOBAL,
      ["/srv/project"],
    );
  expect(edit("$X y$(echo /opencode/b)")).toBe(true);
  expect(edit('a "$X y$(echo /opencode/b)"')).toBe(true);
  expect(edit(join(GLOBAL, "../my agent.md"))).toBe(true);
  expect(edit("/srv/project/my file.md")).toBe(false);
});

describe("a protected path with a blank or a sign that ends a word", () => {
  let root: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "blanks-")));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test.each([
    ["my home", true],
    ["my=home", true],
    ["home", false],
  ])("in the folder %s", (name, expected) => {
    const folder = join(root, name, "conf");
    mkdirSync(folder, { recursive: true });
    const command =
      'cp a "$X home$(echo /conf/b) c" "$X=home$(echo /conf/b) c"';
    expect(asks(command, join(folder, "guard.jsonc"))).toBe(expected);
  });
});
