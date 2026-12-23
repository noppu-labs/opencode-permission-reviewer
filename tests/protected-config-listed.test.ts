import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { touchesProtectedConfig } from "../src/modules/review/services/protected-config.ts";
import { request } from "./helpers.ts";

const NAMES = ["OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "DOT_DIR"] as const;
const PLUGIN = "dot/.config/opencode/plugins/x.js";
const OTHER = "dot/.config/opencode/plugins/y.js";

let root: string;
let project: string;
let config: string;
let before: (string | undefined)[];

beforeEach(() => {
  before = NAMES.map((name) => process.env[name]);
  for (const name of NAMES) delete process.env[name];
  root = realpathSync(mkdtempSync(join(tmpdir(), "listed-")));
  project = join(root, "repo");
  config = join(root, "home", ".config", "opencode");
  mkdirSync(config, { recursive: true });
  mkdirSync(join(project, "dot/.config/opencode/plugins"), { recursive: true });
  mkdirSync(join(project, "tools"));
});

afterEach(() => {
  NAMES.forEach((name, index) => {
    const value = before[index];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  });
  rmSync(root, { recursive: true, force: true });
});

/** Whether an edit of `name` in `folder` goes to the user. */
const asks = (name: string, folder = project): boolean => {
  const pending = request({
    permission: "edit",
    patterns: [name],
    metadata: { filepath: join(folder, name), diff: "" },
    always: ["*"],
  });
  const protectedFile = join(config, "permission-reviewer.jsonc");
  return touchesProtectedConfig(pending, protectedFile, [folder, folder]);
};
const listed = (content: object): void =>
  writeFileSync(join(config, "opencode.json"), JSON.stringify(content));
const command = (...words: string[]): void =>
  listed({ mcp: { x: { type: "local", command: words } } });

describe("the config that OPENCODE_CONFIG names", () => {
  test.each(["custom.json", "opencode.json", "a/b.jsonc", "config"])(
    "is read as one when it is called %s",
    (name) => {
      const file = join(project, "conf", name);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, JSON.stringify({ plugin: [join(project, PLUGIN)] }));
      expect(asks(PLUGIN)).toBe(false);
      process.env.OPENCODE_CONFIG = file;
      expect(asks(PLUGIN)).toBe(true);
      expect(asks("tools/reviewer.js")).toBe(false);
      process.env.OPENCODE_CONFIG = relative(process.cwd(), file);
      expect(asks(PLUGIN)).toBe(true);
    },
  );

  test("is looked for in it when it is a folder", () => {
    const folder = join(project, "conf");
    mkdirSync(folder);
    const plugin = [join(project, PLUGIN)];
    writeFileSync(join(folder, "opencode.json"), JSON.stringify({ plugin }));
    process.env.OPENCODE_CONFIG = folder;
    expect(asks(PLUGIN)).toBe(true);
    expect(asks("tools/reviewer.js")).toBe(false);
  });

  test("keeps the question when it cannot be read", () => {
    const file = join(project, "custom.json");
    writeFileSync(file, "{");
    process.env.OPENCODE_CONFIG = file;
    expect(asks(PLUGIN)).toBe(true);
    process.env.OPENCODE_CONFIG = join(project, "missing.json");
    expect(asks(PLUGIN)).toBe(false);
  });
});

describe("a path under another key of the global config", () => {
  test.each([
    `./${PLUGIN}`,
    PLUGIN,
    `./dot/../${PLUGIN}`,
    `--import=./${PLUGIN}`,
    `sh ./${PLUGIN}`,
    `{env:DOT_DIR}/${PLUGIN}`,
    "{env:DOT_DIR}/x.js",
    "--import={env:DOT_DIR}/x.js",
  ])("that does not show its folder lets the name decide: %s", (text) => {
    command("node", text);
    expect(asks(PLUGIN)).toBe(true);
    expect(asks(OTHER)).toBe(true);
    expect(asks("tools/a.js")).toBe(false);
  });

  test("in the options of a plugin counts the same way", () => {
    const options = { run: `node ./${PLUGIN}` };
    for (const plugin of [["a", options], { package: "a", options }]) {
      listed({ plugin: [plugin] });
      expect(asks(PLUGIN)).toBe(true);
    }
    listed({ plugin: [["a", { mode: "fast" }]] });
    expect(asks(PLUGIN)).toBe(false);
  });

  test("in full keeps the question for that file only", () => {
    process.env.DOT_DIR = join(project, PLUGIN);
    for (const text of [
      join(project, PLUGIN),
      `--import=${join(project, PLUGIN)}`,
      `--import=file://${join(project, PLUGIN)}`,
      `node ${join(project, PLUGIN)} --quiet`,
      "{env:DOT_DIR}",
      "--import={env:DOT_DIR}",
      `cat ${join(project, PLUGIN)}|node`,
      `node ${join(project, PLUGIN)}&`,
      `NODE_PATH=/usr/lib:${join(project, PLUGIN)}`,
    ]) {
      command("node", text);
      expect([text, asks(PLUGIN), asks(OTHER)]).toEqual([text, true, false]);
    }
  });

  test("without a protected name is taken from the session's folder", () => {
    const folder = join(project, "dot/.config/opencode");
    command("node", "./plugins/x.js", "agents/a.md");
    expect(asks("plugins/x.js", folder)).toBe(true);
    expect(asks("agents/a.md", folder)).toBe(true);
    expect(asks("plugins/y.js", folder)).toBe(false);
  });

  test.each([
    [["node", "./tools/server.js"]],
    [["npx", "-y", "@me/server@1.0.0", ".", "./", "../", "./dot", "dot/*"]],
    [["uvx", "--from", "git+https://example.com/a/b", "c"]],
    [["docker", "run", "-v", "{env:HOME}:/data", "--root={env:HOME}"]],
    [["sh", "-c", "exec tools/run --token {env:SOME_TOKEN}"]],
  ])("that leads elsewhere is not in the way: %j", (words) => {
    command(...words);
    expect(asks(PLUGIN)).toBe(false);
    expect(asks("src/reviewer.js")).toBe(false);
  });

  test("a long value of a variable does not let the name decide", () => {
    process.env.DOT_DIR = `a.${"b".repeat(300)}.c/d`;
    const headers = { Authorization: "Bearer {env:DOT_DIR}" };
    listed({ mcp: { x: { type: "remote", url: "https://a.b", headers } } });
    expect(asks(PLUGIN)).toBe(false);
  });

  test("in a prompt or an address is not in the way either", () => {
    const prompt = "Read `~/.config/opencode/AGENTS.md` first, and/or docs/a.";
    const url = "https://example.com/.config/opencode/{env:SOME_TOKEN}";
    listed({ agent: { a: { prompt } }, mcp: { x: { type: "remote", url } } });
    expect(asks(PLUGIN)).toBe(false);
  });
});
