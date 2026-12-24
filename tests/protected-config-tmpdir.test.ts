import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
import { touchesProtectedConfig } from "../src/modules/review/services/protected-config.ts";
import { request } from "./helpers.ts";

const GLOBAL = join(homedir(), ".config/opencode/permission-reviewer.jsonc");
const PROJECT = "/srv/project";

const asks = (command: string): boolean =>
  touchesProtectedConfig(
    request({
      permission: "bash",
      patterns: [command],
      metadata: { command },
      always: [],
    }),
    GLOBAL,
    [PROJECT],
    parseCommand(command),
    "shell",
  );

let savedTmpdir: string | undefined;

beforeEach(() => {
  savedTmpdir = process.env.TMPDIR;
  process.env.TMPDIR = "/var/tmp-of-user/T/";
});

afterEach(() => {
  if (savedTmpdir === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = savedTmpdir;
});

describe("a command that only uses $TMPDIR in a path is not routed", () => {
  test.each([
    "cat $TMPDIR/opencode/a.ts | mytool",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "cp ${TMPDIR}/opencode/a.ts .",
    'mytool "$TMPDIR/opencode"',
  ])("%s", (command) => expect(asks(command)).toBe(false));

  test("a TMPDIR value with several trailing slashes", () => {
    process.env.TMPDIR = "/var/tmp-of-user/T///";
    expect(asks("cp a $TMPDIR/opencode/b")).toBe(false);
  });

  test("a word that continues $TMPDIR with several slashes", () => {
    expect(asks("cp a $TMPDIR///opencode/b")).toBe(false);
  });

  test.each([
    "mytool src/*.ts $TMPDIR/opencode/a",
    "mytool *.md $TMPDIR/opencode/a",
    "{ mytool a; } > $TMPDIR/opencode/a",
    "(mytool a) > $TMPDIR/opencode/a",
    "mytool a && (cd b; mytool) && cat $TMPDIR/opencode/a",
    "cat > a.md <<'E'\n$x\nE\ncat $TMPDIR/opencode/b",
    "python3 - <<'E'\nx = '$5'\nE\ncat $TMPDIR/opencode/b",
  ])("beside plain text: %s", (command) => expect(asks(command)).toBe(false));
});

describe("a command that may set TMPDIR or has another variable is routed", () => {
  test.each([
    "TMPDIR=$X; cp a $TMPDIR/opencode/b",
    "read TMPDIR < f; cp a $TMPDIR/opencode/b",
    "read $'TMPDIR' < f; cp a $TMPDIR/opencode/b",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "cp a ${TMPDIR:-$X}/opencode/b",
    "for TMPDIR in $X; do cp a $TMPDIR/opencode/b; done",
    "cp a $OTHER/opencode/b",
    "unset TMPDIR; cp a $TMPDIR/opencode/b",
    'TMP"DIR"=/x; cp a $TMPDIR/opencode/b',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "export ${A}DIR=$X; cp a $TMPDIR/opencode/b",
  ])("%s", (command) => expect(asks(command)).toBe(true));

  test.each([
    "$X $N=$V",
    '"$X" "$N=$V"',
    "command $X $N=$V",
    "$X",
    "A=1 $X $N=$V",
    "`echo yes` $N=$V",
    "builtin $X $N=$V",
    "noglob $X $N=$V",
    "A[0]=1 $X $N=$V",
    "repeat 1 { $X $N=$V; }",
    "set -A $N $V",
    'trap "$N" DEBUG',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    ": ${(P)N::=$V}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    ': "${(P)N::=$V}"',
    "export $(echo TMP)DIR=x",
    "cat $A",
    "mytool <<E\n$A\nE",
    "mytool <<'E'\n$A\nE",
    "cat > a.md <<E\n$A\nE",
    "mytool '$A'",
    "awk '{print $1}' a",
  ])("beside another expansion: %s", (line) =>
    expect(asks(`${line}\ncp a $TMPDIR/opencode/b`)).toBe(true),
  );

  test.each([
    "export {TMP,X}DIR=x",
    'export {" ",TMP}DIR=x',
    'mytool a{" TMP",X}DIR=x',
    "export TMP?IR=x",
    "export TMP[D]IR=x",
    "printf -v{X,TMP}DIR x",
    "mytool 'export {TMP,X}DIR=x'",
    "mytool 'TMP\\\nDIR=x'",
    "printf -{v,vTMP}DIR x",
    "export TMP(A|D)IR=x",
    "export (X|TMP)DIR=x",
    "export (TMP|X)DIR=x",
    "read TMPDI(R|S)",
    "export (X|TMPDI)(R|S)=x",
    "export TMPDI(R)=x",
  ])("beside a pattern or a split word for the name: %s", (line) =>
    expect(asks(`${line}; cp a $TMPDIR/opencode/b`)).toBe(true),
  );

  test.each([
    "declare -n A",
    "typeset A",
    "local A",
    "mapfile A",
    "readarray A",
  ])("beside a word that gives names in another way: %s", (line) =>
    expect(asks(`${line}; cp a $TMPDIR/opencode/b`)).toBe(true),
  );

  test.each([
    "cat > a.md <<'E';A=$B\n$x\nE\ncat $TMPDIR/opencode/b",
    "cat > a.md <<'E';TMPD\\IR=x\n$x\nE\ncat $TMPDIR/opencode/b",
    "cat() { mytool; }\ncat > a.md <<'E'\n$x\nE\ncat $TMPDIR/opencode/b",
    "cat() { mytool; }\ncat > a.md <<'E'\n$x; cp a $TMPDIR/opencode/b\nE",
    "function cat { mytool; }\ncat > a.md <<'E'\n$x\nE\ncat $TMPDIR/opencode/b",
    "alias cat=mytool\ncat > a.md <<'E'\n$x\nE\ncat $TMPDIR/opencode/b",
    "cat > a.md <<'E'\n$x; cp a $TMPDIR/opencode/b\nE\nmytool a.md",
    "cat > a.md <<'E'\n$x; cp a $TMPDIR/opencode/b\nE\nmytool *.md",
    "cat > a.md <<'E'\n$x; cp a $TMPDIR/opencode/b\nE\nchmod +x a.md; ./a.md",
    "bash <<'E'\n$x; cp a $TMPDIR/opencode/b\nE",
    "bash <<'E'\nexport {TMP,X}DIR=x; cp a $TMPDIR/opencode/b\nE",
    "perl <<'E'\nprint 'a text'\nE\ncat $TMPDIR/opencode/b",
    "perl <\\\n<'E'\nprint 'a text'\nE\ncat $TMPDIR/opencode/b",
    "cat > a.pl <<'E'\nprint 'a text'\nE\nperl a.pl; cat $TMPDIR/opencode/b",
    "perl <<< 'a text'; cat $TMPDIR/opencode/b",
  ])("beside a here-document that may be run: %s", (command) =>
    expect(asks(command)).toBe(true),
  );

  test.each([undefined, { ...parseCommand(""), analysisTruncated: true }])(
    "a command that was not read to its end is routed",
    (parsed) => {
      const command = "cp a $TMPDIR/opencode/b";
      const pending = request({
        permission: "bash",
        patterns: [command],
        metadata: { command },
        always: [],
      });
      expect(
        touchesProtectedConfig(pending, GLOBAL, [PROJECT], parsed, "shell"),
      ).toBe(true);
    },
  );

  test("beside a pattern longer than a path", () => {
    const line = (length: number): string =>
      `mytool ${"?".repeat(length)}; cp a $TMPDIR/opencode/b`;
    expect(asks(line(4096))).toBe(false);
    expect(asks(line(4097))).toBe(true);
  });

  test("beside a pattern with many brackets", () => {
    const line = (count: number): string =>
      `mytool ${"[".repeat(count)}; cp a $TMPDIR/opencode/b`;
    expect(asks(line(16))).toBe(false);
    expect(asks(line(17))).toBe(true);
  });

  test("beside many long patterns, in a short time", () => {
    const words = Array(24).fill("[[.".repeat(1366).slice(0, 4096)).join(" ");
    const started = performance.now();
    expect(asks(`mytool ${words}; cp a $TMPDIR/opencode/b`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("beside a very long pattern, in a short time", () => {
    const started = performance.now();
    expect(asks(`mytool ${"[".repeat(40_000)}; cp a $TMPDIR/opencode/b`)).toBe(
      true,
    );
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("in a quoted text that another program expands", () => {
    expect(asks("mytool 'cp a $TMPDIR/opencode/b'")).toBe(true);
  });

  test.each(["/var/tmp of user/T", "/var/tmp-*/T"])(
    "a TMPDIR value that is not a plain path is routed: %s",
    (value) => {
      process.env.TMPDIR = value;
      expect(asks("cp a $TMPDIR/opencode/b")).toBe(true);
    },
  );

  test("a request without the command's text is routed", () => {
    const command = "cp a $TMPDIR/opencode/b";
    const pending = request({
      permission: "bash",
      patterns: [command],
      metadata: {},
      always: [],
    });
    expect(
      touchesProtectedConfig(
        pending,
        GLOBAL,
        [PROJECT],
        parseCommand(command),
        "shell",
      ),
    ).toBe(true);
  });

  test.each(["patterns", "always"])(
    "a shell text beside the command is routed: %s",
    (field) => {
      const command = "cp a $TMPDIR/opencode/b";
      const pending = request({
        permission: "bash",
        patterns: [command],
        metadata: { command },
        always: [],
        [field]: ["mytool"],
      });
      expect(
        touchesProtectedConfig(
          pending,
          GLOBAL,
          [PROJECT],
          parseCommand(command),
          "shell",
        ),
      ).toBe(true);
    },
  );

  test.each([undefined, "", "tmp"])(
    "without a full path in TMPDIR, %p is routed",
    (value) => {
      if (value === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = value;
      expect(asks("cp a $TMPDIR/opencode/b")).toBe(true);
    },
  );

  test("a TMPDIR that is the config directory's parent is routed", () => {
    process.env.TMPDIR = join(homedir(), ".config");
    expect(asks("cp a $TMPDIR/opencode/b")).toBe(true);
  });

  test("a file tool's path with a space and $TMPDIR is routed", () => {
    const path = "x $TMPDIR/opencode/a";
    const pending = request({
      permission: "edit",
      patterns: [path],
      metadata: { filepath: path },
      always: [],
    });
    expect(
      touchesProtectedConfig(
        pending,
        GLOBAL,
        [PROJECT],
        parseCommand("mytool"),
        "edit",
      ),
    ).toBe(true);
  });
});
