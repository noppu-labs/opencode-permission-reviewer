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

  test("an ordinary variable argument is not a command name", () => {
    expect(asks("cp $A $TMPDIR/opencode/b")).toBe(false);
  });
});

describe("a command that may set TMPDIR or has another variable is routed", () => {
  test.each([
    "TMPDIR=$X; cp a $TMPDIR/opencode/b",
    "read TMPDIR < f; cp a $TMPDIR/opencode/b",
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
    "$X $N=$V; cp a $TMPDIR/opencode/b",
    '"$X" "$N=$V"; cp a $TMPDIR/opencode/b',
    "command $X $N=$V; cp a $TMPDIR/opencode/b",
    "$X; cp a $TMPDIR/opencode/b",
    "A=1 $X $N=$V; cp a $TMPDIR/opencode/b",
    "`echo yes` $N=$V; cp a $TMPDIR/opencode/b",
  ])("a command name the text does not show is routed: %s", (command) =>
    expect(asks(command)).toBe(true),
  );

  test.each([
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    ": ${(P)N::=$V}; cp a $TMPDIR/opencode/b",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    ": ${(P)N:=$V}; cp a $TMPDIR/opencode/b",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    ': "${(P)N::=$V}"; cp a $TMPDIR/opencode/b',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    ': "${(P)N:=$V}"; cp a $TMPDIR/opencode/b',
  ])("a zsh variable name is routed: %s", (command) =>
    expect(asks(command)).toBe(true),
  );

  test("a trap is routed", () => {
    expect(asks('trap "$N=$V" DEBUG; cp a $TMPDIR/opencode/b')).toBe(true);
  });

  test.each(["/var/tmp of user/T", "/var/tmp-*/T"])(
    "a TMPDIR value that is not a plain path is routed: %s",
    (value) => {
      process.env.TMPDIR = value;
      expect(asks("cp a $TMPDIR/opencode/b")).toBe(true);
    },
  );

  test("a setter in another shell text of the request is routed", () => {
    const pending = request({
      permission: "bash",
      patterns: ["TMPDIR=/x", "cp a $TMPDIR/opencode/b"],
      metadata: {},
      always: [],
    });
    expect(
      touchesProtectedConfig(pending, GLOBAL, [PROJECT], undefined, "shell"),
    ).toBe(true);
  });

  test("a setter in a pattern beside the command is routed", () => {
    const command = "cp a $TMPDIR/opencode/b";
    const pending = request({
      permission: "bash",
      patterns: ["TMPDIR=/x", command],
      metadata: { command },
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
