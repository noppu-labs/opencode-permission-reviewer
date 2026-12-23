import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  protectedConfigMatch,
  touchesProtectedConfig,
} from "../src/modules/review/services/protected-config.ts";
import { request } from "./helpers.ts";

const GLOBAL = join(homedir(), ".config/opencode/permission-reviewer.jsonc");

type Pending = ReturnType<typeof request>;

const bash = (command: string, metadata: object = {}): Pending =>
  request({
    permission: "bash",
    patterns: [command],
    metadata: { command, ...metadata },
    always: [],
  });
const asks = (pending: Pending, tool?: string): boolean =>
  touchesProtectedConfig(pending, GLOBAL, ["/srv/project"], undefined, tool);

const LOOP =
  'for f in ~/.config/opencode/opencode.json ~/.config/opencode/AGENTS.md; do [ -f "$f" ] && echo "=== $f" && sed -n \'1,160p\' "$f"; done';

describe("a command that only reads is not routed", () => {
  test.each([
    LOOP,
    `opencode --version 2>/dev/null || true; ${LOOP}`,
    "find ~/.config ~/.local/share ~/.cache -maxdepth 4 -iname '*kilo*' 2>/dev/null | head -60",
    "cat ~/.config/opencode/permission-reviewer.jsonc",
    "ls -la ~/.config",
    "ls ~/*",
    "grep -rn permission-reviewer.jsonc src docs",
    "cd ~/.config/opencode && ls -la && cat opencode.json",
    "echo $XDG_CONFIG_HOME",
    "x=$(cat a/b); echo $x",
    "git log --oneline -- modules/opencode/permission-reviewer.jsonc",
    "jq . ~/.config/opencode/opencode.json > /srv/copy.json",
  ])("%s", (command) => expect(asks(bash(command))).toBe(false));
});

describe("a command that may write is routed", () => {
  test.each([
    `${LOOP}; rm ~/.config/opencode/a`,
    LOOP.replace("sed -n", "sed -i"),
    LOOP.replace("~/.config/opencode/AGENTS.md", "-i"),
    "find ~/.config -maxdepth 4 -iname '*kilo*' -delete",
    "find ~/.config -iname '*kilo*' -exec rm {} +",
    "find ~/.config -iname '*kilo*' | xargs rm",
    "cat ~/.config/opencode/a | tee ~/.config/opencode/b",
    "cat a > ~/.config/opencode/opencode.json",
    "echo x >> ~/.config/opencode/AGENTS.md",
    "cat ~/.config/opencode/a > b",
    'cat ~/.config/opencode/a > "$out"',
    "python3 -c 'print(1)' ~/.config/opencode/a",
    "ls ~/.config/opencode; mytool",
    "ls() { rm ~/.config/opencode/a; }; ls",
    "PATH=~/bin; ls ~/.config/opencode",
    "ln -s ~/.config/opencode x",
    "cd ~/.config/opencode && git status",
  ])("%s", (command) => expect(asks(bash(command))).toBe(true));

  test("a command that no metadata states", () => {
    const pending = bash("cat ~/.config/opencode/a");
    pending.metadata = {};
    expect(asks(pending)).toBe(true);
  });

  test("a command that only the tool input states", () => {
    const command = "cat ~/.config/opencode/a";
    const pending = bash(command);
    pending.metadata = { toolInput: { command, code: "x" } };
    expect(asks(pending)).toBe(true);
  });

  test("a git command in a stated directory", () => {
    const command = "git log -- permission-reviewer.jsonc";
    expect(asks(bash(command))).toBe(false);
    expect(asks(bash(command, { workdir: "/srv/other" }))).toBe(true);
    expect(touchesProtectedConfig(bash(command), GLOBAL)).toBe(true);
    expect(
      touchesProtectedConfig(bash(command), GLOBAL, [join(GLOBAL, "..")]),
    ).toBe(true);
  });
});

describe("an output file is looked up on disk", () => {
  let root: string;
  let file: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "reads-")));
    mkdirSync(join(root, "conf"));
    file = join(root, "conf", "permission-reviewer.jsonc");
    writeFileSync(file, "{}");
    writeFileSync(join(root, "plain"), "");
    symlinkSync(file, join(root, "link"));
    linkSync(file, join(root, "second"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test.each([
    ["plain", false],
    ["new", false],
    ["link", true],
    ["second", true],
    ["conf/new", true],
  ])("%s", (name, expected) => {
    const command = `cat ${file} > ${join(root, name)}`;
    expect(touchesProtectedConfig(bash(command), file, ["/srv"])).toBe(
      expected,
    );
  });
});

describe("a request to leave the project", () => {
  const directory = join(homedir(), ".config/opencode");
  const external = (metadata: object): Pending =>
    request({
      permission: "external_directory",
      patterns: [`${directory}/*`],
      metadata: { ...metadata },
      always: [`${directory}/*`],
    });

  test.each(["read", "glob", "grep", "list"])(
    "of the %s tool is not routed",
    (tool) => expect(asks(external({ filepath: GLOBAL }), tool)).toBe(false),
  );

  test.each(["edit", "write", "apply_patch", "cd", "execute", undefined])(
    "of %s is routed",
    (tool) => expect(asks(external({ filepath: GLOBAL }), tool)).toBe(true),
  );

  test("of a shell for a git command is routed, as its directory is not stated", () => {
    expect(asks(external({ command: "git status" }), "bash")).toBe(true);
  });

  test("of a shell is judged by its command", () => {
    const command = "cat ~/.config/opencode/opencode.json";
    expect(asks(external({ command }), "bash")).toBe(false);
    expect(asks(external({ toolInput: { command } }), "shell")).toBe(false);
    expect(asks(external({ command }))).toBe(true);
    const write = "touch ~/.config/opencode/opencode.json";
    expect(asks(external({ command: write }), "bash")).toBe(true);
    expect(asks(external({ toolInput: {} }), "shell")).toBe(true);
  });
});

test.each([
  ["mytool ~/.config/opencode/a", 'It names ".config/opencode".'],
  ["mytool permission-reviewer.json", 'It names "permission-reviewer.json".'],
  ["mytool ~/.config", 'It names ".config".'],
  [
    "mytool ~/.c?nfig/opencode/a",
    "A path, pattern or variable in it could be one of those files.",
  ],
  ["cd ~ && touch x && echo x > AGENTS.md", "It writes to one of those files."],
  ["mytool a", undefined],
])("the reason for %s says what matched", (command, expected) => {
  const context = { directories: ["/srv/project"] };
  expect(protectedConfigMatch(bash(command), GLOBAL, context)).toBe(
    expected as string,
  );
});
