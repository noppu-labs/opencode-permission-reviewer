import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { touchesProtectedConfig } from "../src/modules/review/services/protected-config.ts";
import { outsideOf } from "../src/modules/review/services/protected-config-edits.ts";
import { linkTargetsIn } from "../src/modules/review/services/protected-config-links.ts";
import { request } from "./helpers.ts";

type Pending = ReturnType<typeof request>;

let root: string;
let project: string;
let config: string;
let protectedFile: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "file-tools-")));
  project = join(root, "dotfiles");
  config = join(root, "home", ".config", "opencode");
  protectedFile = join(config, "permission-reviewer.jsonc");
  mkdirSync(join(config, "agents"), { recursive: true });
  mkdirSync(join(project, "modules", "opencode"), { recursive: true });
  mkdirSync(join(project, "stow", ".config", "opencode", "agents"), {
    recursive: true,
  });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const asks = (pending: Pending): boolean =>
  touchesProtectedConfig(pending, protectedFile, [project, project]);

/** The request V1's `edit` and `write` tools send. */
const v1Edit = (path: string): Pending =>
  request({
    permission: "edit",
    patterns: [relative(project, path)],
    metadata: { filepath: path, diff: "" },
    always: ["*"],
  });

/** The request V1's `apply_patch` tool sends for one file. */
const v1Patch = (path: string, movePath?: string): Pending => {
  const name = relative(project, path);
  return request({
    permission: "edit",
    patterns: [name],
    metadata: {
      filepath: name,
      files: [{ filePath: path, relativePath: name, movePath }],
    },
    always: ["*"],
  });
};

/** The request V2's `edit` and `write` tools send. */
const v2Edit = (resource: string, path: string): Pending =>
  request({
    permission: "edit",
    patterns: [resource],
    metadata: { toolInput: { path, content: "x" } },
    always: [],
  });

const ORDINARY = [
  "modules/opencode/permission-reviewer.jsonc",
  "docs/examples/permission-reviewer.json",
  "stow/.config/opencode/opencode.json",
  "stow/.config/git/config",
  "src/reviewer.js",
  "vite.config",
  "tests/xdg_config_home.test.ts",
];

describe("a file tool on a repository file with a config-like name", () => {
  test.each(ORDINARY)("V1 edit of %s is not routed", (name) => {
    expect(asks(v1Edit(join(project, name)))).toBe(false);
  });

  test.each(ORDINARY)("V1 patch of %s is not routed", (name) => {
    expect(asks(v1Patch(join(project, name)))).toBe(false);
  });

  test.each(ORDINARY)("V2 edit of %s by full path is not routed", (name) => {
    expect(asks(v2Edit(name, join(project, name)))).toBe(false);
  });

  test("V2 names the file relative to a directory the request does not state, so it is routed", () => {
    const name = "permission-reviewer.jsonc";
    expect(asks(v2Edit(name, name))).toBe(true);
    expect(asks(v2Edit(name, `./${name}`))).toBe(true);
  });

  test("a pattern that no full path of the request covers is routed", () => {
    const pending = v1Edit(join(project, "src/a.ts"));
    pending.patterns.push("permission-reviewer.jsonc");
    expect(asks(pending)).toBe(true);
  });
});

describe("a file tool on a protected file", () => {
  test.each([
    "permission-reviewer.jsonc",
    "opencode.json",
    "AGENTS.md",
    "skills/x/SKILL.md",
    "themes/t.json",
  ])("an edit of the config directory's %s is routed", (name) => {
    const path = join(config, name);
    expect(asks(v1Edit(path))).toBe(true);
    expect(asks(v1Patch(path))).toBe(true);
    expect(asks(v2Edit(path, path))).toBe(true);
  });

  test("a move into the config directory is routed", () => {
    const from = join(project, "a.json");
    expect(asks(v1Patch(from, join(config, "opencode.json")))).toBe(true);
  });

  test.each([".opencode/permission-reviewer.jsonc"])(
    "the project config %s is routed",
    (name) => {
      expect(asks(v1Edit(join(project, name)))).toBe(true);
      expect(asks(v1Patch(join(project, name)))).toBe(true);
    },
  );

  test("the file a config entry links to is routed", () => {
    const real = join(project, "stow/.config/opencode/AGENTS.md");
    writeFileSync(real, "");
    symlinkSync(real, join(config, "AGENTS.md"));
    expect(asks(v1Edit(real))).toBe(true);
  });

  test("a file that a nested config entry links to is routed", () => {
    const real = join(project, "stow/.config/opencode/agents/x.md");
    writeFileSync(real, "");
    symlinkSync(real, join(config, "agents", "x.md"));
    expect(asks(v1Edit(real))).toBe(true);
  });

  test("a new file in a directory that a config entry links to is routed", () => {
    const real = join(project, "stow/.config/opencode/agents");
    symlinkSync(real, join(config, "agent"));
    expect(asks(v1Edit(join(real, "new.md")))).toBe(true);
  });

  test("a link inside a linked directory is followed", () => {
    const plugins = join(root, "plugins");
    const real = join(project, "src", "reviewer.js");
    mkdirSync(plugins);
    mkdirSync(join(project, "src"));
    writeFileSync(real, "");
    symlinkSync(real, join(plugins, "p.js"));
    symlinkSync(plugins, join(config, "plugins"));
    expect(asks(v1Edit(real))).toBe(true);
  });

  test("a linked package is followed and an installed one is not read", () => {
    const real = join(project, "plugin");
    const packages = join(config, "node_modules", "@scope");
    mkdirSync(real);
    mkdirSync(join(packages, "installed", "deep"), { recursive: true });
    symlinkSync(real, join(packages, "linked"));
    expect(asks(v1Edit(join(real, "reviewer.js")))).toBe(true);
    const other = join(project, "other");
    symlinkSync(other, join(packages, "installed", "deep", "link"));
    expect(asks(v1Edit(join(other, "reviewer.js")))).toBe(false);
  });

  test("the links of a directory with too many entries are not known", () => {
    for (const name of ["a", "b", "c"]) writeFileSync(join(config, name), "");
    // The config directory and the one in it count for ten entries each.
    expect(linkTargetsIn([config], 24)).toEqual([]);
    expect(linkTargetsIn([config], 23)).toBeUndefined();
  });

  test("a second name of the config file is routed", () => {
    const other = join(project, "modules/opencode/permission-reviewer.jsonc");
    writeFileSync(protectedFile, "{}");
    linkSync(protectedFile, other);
    expect(asks(v1Edit(other))).toBe(true);
  });
});

describe("a file tool's request that hides where a file is", () => {
  const real = (): string => join(project, "stow/.config/opencode/agents/x.md");
  const linkEntry = (): void => {
    writeFileSync(real(), "");
    symlinkSync(real(), join(config, "agents", "x.md"));
  };
  /** The request V2's `patch` tool sends: only names, joined in `filepath`. */
  const v2Patch = (...names: string[]): Pending =>
    request({
      permission: "edit",
      patterns: names,
      metadata: {
        filepath: names.join(", "),
        files: names.map((file) => ({ file })),
        toolInput: { patchText: "" },
      },
      always: [],
    });

  test("the joined names of a V2 patch state no full path", () => {
    linkEntry();
    const name = "stow/.config/opencode/agents/x.md";
    expect(asks(v2Patch("/tmp/x/a", `../${name}`))).toBe(true);
    expect(asks(v2Patch("/tmp/x/a", name, `/tmp/x/${name}`))).toBe(true);
    expect(
      asks(v2Patch("/tmp/x/a", "permission-reviewer.jsonc", "/tmp/b/c")),
    ).toBe(true);
  });

  test("V2 takes `$HOME` and `file:` in a path as plain names", () => {
    symlinkSync(config, join(project, "$HOME"));
    mkdirSync(join(project, "file:"));
    symlinkSync(config, join(project, "file:", "conf"));
    for (const start of ["$HOME", "$XDG_CONFIG_HOME", "file:/conf"]) {
      const path = `${start}/permission-reviewer.jsonc`;
      expect(asks(v2Edit(path, path))).toBe(true);
    }
  });

  test("a link through the project's config directory is followed", () => {
    mkdirSync(join(project, "oc"));
    symlinkSync(join(project, "oc"), join(project, ".opencode"));
    const path = join(project, "oc", "permission-reviewer.jsonc");
    expect(asks(v1Edit(path))).toBe(true);
  });

  test("a directory that OPENCODE_CONFIG_DIR names keeps the question", () => {
    const saved = process.env.OPENCODE_CONFIG_DIR;
    process.env.OPENCODE_CONFIG_DIR = join(project, "stow/.config/opencode");
    try {
      const path = join(project, "stow/.config/opencode/opencode.json");
      expect(asks(v1Edit(path))).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.OPENCODE_CONFIG_DIR;
      else process.env.OPENCODE_CONFIG_DIR = saved;
    }
  });

  test("a linked dependency of an installed package is followed", () => {
    const linked = join(project, "dep");
    mkdirSync(linked);
    for (const inner of ["node_modules/a", "node_modules/.pnpm/a@1"]) {
      const packages = join(config, inner, "node_modules");
      mkdirSync(packages, { recursive: true });
      const link = join(packages, "dep");
      symlinkSync(linked, link);
      expect(asks(v1Edit(join(linked, "reviewer.js")))).toBe(true);
      unlinkSync(link);
    }
    expect(asks(v1Edit(join(linked, "reviewer.js")))).toBe(false);
  });

  test("a request looks up at most 100 paths", () => {
    const paths = Array.from({ length: 101 }, (_, i) =>
      join(project, "a/".repeat(i), "reviewer.js"),
    );
    const patch = (files: string[]): Pending =>
      request({
        permission: "edit",
        patterns: files.map((path) => relative(project, path)),
        metadata: { files: files.map((filePath) => ({ filePath })) },
        always: [],
      });
    expect(asks(patch(paths.slice(1)))).toBe(false);
    expect(asks(patch(paths))).toBe(true);
  });
});

describe("files that the global config lists", () => {
  const listed = (text: string): void =>
    writeFileSync(join(config, "opencode.jsonc"), text);
  const plugin = (): string => join(project, "plug", "dist", "reviewer.js");
  const rules = (): string => join(project, "stow/.config/opencode/rules.md");

  beforeEach(() => {
    mkdirSync(join(project, "plug", "dist"), { recursive: true });
    writeFileSync(join(project, "plug", "package.json"), "{}");
    writeFileSync(join(project, "plug", "index.js"), "");
  });

  test("are not in the way when it lists none of them", () => {
    listed('{ "plugin": ["some-package@1.0.0"] } // no local file');
    expect(asks(v1Edit(plugin()))).toBe(false);
    expect(asks(v1Edit(rules()))).toBe(false);
  });

  test("the package of a plugin keeps the question", () => {
    const file = join(project, "plug", "index.js");
    for (const entry of [
      JSON.stringify(file),
      JSON.stringify(`file://${file}`),
      JSON.stringify([relative(config, join(project, "plug")), {}]),
      JSON.stringify({ package: file }),
    ]) {
      listed(`{ "plugin": [${entry}], }`);
      expect(asks(v1Edit(plugin()))).toBe(true);
      expect(asks(v1Edit(rules()))).toBe(false);
    }
  });

  test("an instruction file or pattern keeps the question", () => {
    for (const entry of [rules(), join(project, "stow/.config/**/*.md")]) {
      listed(JSON.stringify({ instructions: [entry] }));
      expect(asks(v1Edit(rules()))).toBe(true);
      expect(asks(v1Edit(plugin()))).toBe(false);
    }
  });

  // In each of these the name of the edited file decides.
  test.each([
    ["a list that cannot be read", '{ "plugin": ['],
    ["an entry from a variable", '{ "plugin": ["{env:X}/a.js"] }'],
    [
      "a text taken from a file",
      '{ "agent": { "build": { "prompt": "{file:~/dot/p.md}" } } }',
    ],
    [
      "an escaped one",
      '{ "agent": { "build": { "prompt": "\\u007bfile:~/dot/p.md}" } } }',
    ],
    // OpenCode looks for these from each session's directory upward.
    [
      "a relative instruction",
      '{ "instructions": ["stow/.config/opencode/rules.md"] }',
    ],
    ["a relative pattern", '{ "instructions": ["**/rules.md"] }'],
    // npm links the directory of such a package.
    ["a package at a path", '{ "plugin": ["plug@file:/home/me/plug"] }'],
    ["the same without a name", '{ "plugin": ["file:../plug"] }'],
    ["the same without file:", '{ "plugin": ["@me/plug@../plug"] }'],
    ["a linked package", '{ "plugin": [["plug@link:~/plug", {}]] }'],
  ])("%s keeps the question", (_, text) => {
    listed(text);
    expect(asks(v1Edit(plugin()))).toBe(true);
    expect(asks(v1Edit(rules()))).toBe(true);
    expect(asks(v1Edit(join(project, "src/a.ts")))).toBe(false);
  });

  test.each([
    '{ "plugin": ["@me/plug@^1.0.0", "github:me/plug"] }',
    '{ "instructions": ["https://example.com/rules.md"] }',
    '{ "provider": { "x": { "apiKey": "{env:KEY}" } } }',
  ])("%s names no local file", (text) => {
    listed(text);
    expect(asks(v1Edit(plugin()))).toBe(false);
    expect(asks(v1Edit(rules()))).toBe(false);
  });

  test("a path under any other key keeps the question", () => {
    const command = ["node", plugin()];
    listed(JSON.stringify({ mcp: { x: { type: "local", command } } }));
    expect(asks(v1Edit(plugin()))).toBe(true);
    expect(asks(v1Edit(rules()))).toBe(false);
  });

  test("the config that a variable holds is read too", () => {
    const before = process.env.OPENCODE_CONFIG_CONTENT;
    process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      plugin: ["./plug"],
    });
    try {
      expect(asks(v1Edit(plugin()))).toBe(true);
      expect(asks(v1Edit(rules()))).toBe(false);
    } finally {
      if (before === undefined) delete process.env.OPENCODE_CONFIG_CONTENT;
      else process.env.OPENCODE_CONFIG_CONTENT = before;
    }
  });
});

describe("a link in another directory a reviewer session loads", () => {
  test("is followed", () => {
    const other = join(root, "home", ".opencode");
    mkdirSync(join(other, "agents"), { recursive: true });
    const real = join(project, "stow/.config/opencode/x.md");
    writeFileSync(real, "");
    symlinkSync(real, join(other, "agents", "x.md"));
    const outside = outsideOf({ targets: [config, other], named: () => [] });
    expect(outside(real)).toBe(false);
    expect(outside(join(project, "stow/.config/opencode/y.md"))).toBe(true);
  });
});

describe("web tools", () => {
  test.each([
    "https://github.com/o/r/blob/main/.config/opencode/opencode.json",
    "https://example.com/permission-reviewer.jsonc",
  ])("a fetch of %s is not routed", (url) => {
    const pending = request({
      permission: "webfetch",
      patterns: [url],
      metadata: { url },
      always: ["*"],
    });
    expect(asks(pending)).toBe(false);
  });

  test("a search that mentions the config is not routed", () => {
    const query = "where is ~/.config/opencode";
    const pending = request({
      permission: "websearch",
      patterns: [query],
      metadata: { query },
      always: ["*"],
    });
    expect(asks(pending)).toBe(false);
  });

  test("a fetch of something else than a web address is routed as before", () => {
    const pending = request({
      permission: "webfetch",
      patterns: ["~/.config/opencode/opencode.json"],
      metadata: {},
      always: [],
    });
    expect(asks(pending)).toBe(true);
  });

  test("an unknown tool is routed as before", () => {
    const pending = request({
      permission: "files_save",
      patterns: ["~/.config/opencode/opencode.json"],
      metadata: {},
      always: [],
    });
    expect(asks(pending)).toBe(true);
  });
});
