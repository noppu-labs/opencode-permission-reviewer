import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
import { touchesProtectedConfig } from "../src/modules/review/services/protected-config.ts";
import { request } from "./helpers.ts";

const GLOBAL = join(
  homedir(),
  ".config",
  "opencode",
  "permission-reviewer.jsonc",
);

describe("touchesProtectedConfig", () => {
  test("an edit whose filepath is the global config path is protected", () => {
    const pending = request({
      permission: "edit",
      patterns: ["src/x.ts"],
      metadata: { filepath: GLOBAL },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test("a leading ~ expands to the home directory", () => {
    const pending = request({
      permission: "edit",
      patterns: ["~/.config/opencode/permission-reviewer.jsonc"],
      metadata: {},
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test("a bash redirect into the config is protected", () => {
    const command = "echo '{}' > ~/.config/opencode/permission-reviewer.jsonc";
    const pending = request({
      permission: "bash",
      patterns: [command],
      metadata: { command },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test("a sed -i naming the file in a different case is protected", () => {
    const command =
      "sed -i '' s/x/y/ ~/.config/opencode/PERMISSION-REVIEWER.jsonc";
    const pending = request({
      permission: "bash",
      patterns: [command],
      metadata: { command },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test.each([
    ["filepath", { filepath: GLOBAL }],
    ["filePath", { filePath: GLOBAL }],
    ["path", { path: GLOBAL }],
    ["filename", { filename: GLOBAL }],
    ["movePath", { movePath: GLOBAL }],
    [
      "files[].filePath",
      { files: [{ filePath: "a.ts" }, { filePath: GLOBAL }] },
    ],
    ["files[].file", { files: [{ file: GLOBAL }] }],
    ["files[].movePath", { files: [{ filePath: "a.ts", movePath: GLOBAL }] }],
    ["files[].path", { files: [{ path: GLOBAL }] }],
  ])("a path in metadata.%s is protected", (_key, metadata) => {
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata,
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test("a broad spelling in a path key is protected", () => {
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata: { files: [{ filePath: "~/.config/opencode/*.jsonc" }] },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test("the command in metadata is checked", () => {
    const pending = request({
      permission: "bash",
      patterns: [],
      metadata: { command: "mv ~/.config/opencode /tmp/x" },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  const indirect = "f=$(ls *.jsonc); sed -i '' 's/true/false/' \"$f\"";
  test.each([
    ["workdir", { command: indirect, workdir: join(GLOBAL, "..") }],
    [
      "toolInput.workdir",
      {
        command: indirect,
        toolInput: { command: indirect, workdir: "~/.config/opencode" },
      },
    ],
  ])(
    "a bash command run in the config directory through metadata.%s is protected",
    (_key, metadata) => {
      const pending = request({
        permission: "bash",
        patterns: [indirect],
        metadata,
        always: [],
      });
      expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
    },
  );

  test.each([
    ["toolInput.filePath", { toolInput: { filePath: GLOBAL } }],
    ["toolInput.path", { toolInput: { path: GLOBAL } }],
  ])("a path in metadata.%s is protected", (_key, metadata) => {
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata,
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test("a bash command run in an unrelated workdir is not protected", () => {
    const pending = request({
      permission: "bash",
      patterns: [indirect],
      metadata: { command: indirect, toolInput: { workdir: "/srv/project" } },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(false);
  });

  test.each([
    "+import cfg from './vite.config'",
    "+// see ~/.config for settings",
    "+const p = process.env.XDG_CONFIG_HOME",
    "+export * from './reviewer.js'",
    `+const f = "${GLOBAL}"`,
  ])("an edit whose diff only mentions %s is not protected", (line) => {
    const pending = request({
      permission: "edit",
      patterns: ["src/app.ts"],
      metadata: {
        filepath: "src/app.ts",
        diff: `--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1,2 @@\n ok\n${line}\n`,
        files: [
          { filePath: "src/app.ts", before: "", after: line, diff: line },
        ],
      },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(false);
  });

  test("the content and description of a request are not scanned", () => {
    const edit = request({
      permission: "write",
      patterns: ["notes.md"],
      metadata: {
        filepath: "notes.md",
        content: `edit ${GLOBAL} later`,
        description: "see ~/.config/opencode",
      },
      always: [],
    });
    expect(touchesProtectedConfig(edit, GLOBAL)).toBe(false);
    const command = "echo hi";
    const bash = request({
      permission: "bash",
      patterns: [command],
      metadata: { command, description: "check ~/.config/opencode settings" },
      always: [],
    });
    expect(touchesProtectedConfig(bash, GLOBAL)).toBe(false);
  });

  test("the always patterns are checked", () => {
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata: {},
      always: [GLOBAL],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test.each(["read", "glob", "grep", "list"])(
    "a %s of the file is not protected",
    (permission) => {
      const pending = request({
        permission,
        patterns: [GLOBAL],
        metadata: { filepath: GLOBAL },
        always: [GLOBAL],
      });
      expect(touchesProtectedConfig(pending, GLOBAL)).toBe(false);
    },
  );

  test("an edit of an unrelated file is not protected", () => {
    const pending = request({
      permission: "edit",
      patterns: ["src/x.ts"],
      metadata: { filepath: "src/x.ts" },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(false);
  });

  const bash = (command: string): ReturnType<typeof request> =>
    request({
      permission: "bash",
      patterns: [command],
      metadata: { command },
      always: [],
    });

  test.each([
    "sed -i '' s/true/false/ ~/.config/opencode/permission-reviewer.js*",
    "sed -i '' s/true/false/ ~/.config/opencode/permission-rev*.jsonc",
    "sed -i '' s/true/false/ ~/.config/opencode/permission-reviewer.{jsonc,bak}",
    "sed -i '' s/true/false/ ~/.config/opencode/permission-reviewer.js''onc",
    "sed -i '' s/true/false/ ~/.config/opencode/permission-reviewer.\\jsonc",
    "p=permission; sed -i '' s/true/false/ ~/.config/opencode/$p-reviewer.jsonc",
    "cd ~/.config/opencode && sed -i '' s/true/false/ *reviewer*",
    "cd $HOME/.config/opencode && sed -i '' s/true/false/ *reviewer*",
    `cd "$\{HOME}/.config/opencode" && ls`,
    "mv ~/.config/opencode ~/x",
    "cd ~/.config && mv opencode x",
    "cd ~/.config; sed -i '' s/true/false/ op*/perm*",
    "sed -i '' s/true/false/ ~/.config/{opencode,x}/permission-reviewer.jsonc",
    "sed -i '' s/true/false/ ~/.config/$d/permission-reviewer.jsonc",
    "sed -i '' s/true/false/ ~/.config/*/permission-reviewer.jsonc",
    "sed -i '' s/true/false/ $XDG_CONFIG_HOME/opencode/permission-reviewer.jsonc",
    `cd $\{XDG_CONFIG_HOME}/o* && sed -i '' s/true/false/ *.jsonc`,
    "mv /Users/someone/.config/opencode /tmp/x",
    "mv ~/.CONFIG/OpenCode /tmp/x",
  ])("a bash evasion is routed to the user: %s", (command) => {
    expect(touchesProtectedConfig(bash(command), GLOBAL)).toBe(true);
  });

  test("the directory of a non-default protected path is matched in any form", () => {
    const protectedPath = "/srv/custom-conf/settings.jsonc";
    expect(
      touchesProtectedConfig(
        bash("sed -i '' s/true/false/ /srv/custom-conf/set*"),
        protectedPath,
      ),
    ).toBe(true);
    expect(
      touchesProtectedConfig(bash("mv /srv/CUSTOM-conf /tmp/x"), protectedPath),
    ).toBe(true);
  });

  test("an edit using an evasion form is routed to the user", () => {
    const pending = request({
      permission: "edit",
      patterns: ["~/.config/opencode/*.jsonc"],
      metadata: {},
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test.each([
    "ls ~/.config/git",
    "cat ~/.configure-notes",
    "cat ~/.config/git/config",
    "cd ~/PycharmProjects/opencode-permission-reviewer && ls *.ts",
    "cd /Users/someone/opencode-permission-reviewer && sed -i '' s/a/b/ src/*reviewer*.ts",
    "git -C ~/PycharmProjects/opencode-permission-reviewer status",
  ])("an unrelated bash command is not routed: %s", (command) => {
    expect(touchesProtectedConfig(bash(command), GLOBAL)).toBe(false);
  });

  test("an edit inside the plugin's own repository is not routed", () => {
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata: {
        filepath:
          "/Users/someone/PycharmProjects/opencode-permission-reviewer/src/x.ts",
      },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(false);
  });

  describe("symlinked paths", () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "protected-config-"));
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    test("the real path behind a symlinked protected path is protected", () => {
      const real = join(dir, "real");
      mkdirSync(real);
      const target = join(real, "settings.jsonc");
      writeFileSync(target, "{}");
      const link = join(dir, "link.jsonc");
      symlinkSync(target, link);
      const pending = request({
        permission: "edit",
        patterns: [],
        metadata: { filepath: realpathSync(target) },
        always: [],
      });
      expect(touchesProtectedConfig(pending, link)).toBe(true);
    });

    test("an edit of a symlink created earlier that points at the protected file is protected", () => {
      const real = join(dir, "real");
      mkdirSync(real);
      const target = join(real, "settings.jsonc");
      writeFileSync(target, "{}");
      const link = join(dir, "x");
      symlinkSync(target, link);
      const pending = request({
        permission: "edit",
        patterns: [],
        metadata: { filepath: link },
        always: [],
      });
      expect(touchesProtectedConfig(pending, target)).toBe(true);
    });

    test("a bash command naming such a symlink is left to the reviewer", () => {
      const real = join(dir, "real");
      mkdirSync(real);
      const target = join(real, "settings.jsonc");
      writeFileSync(target, "{}");
      const link = join(dir, "x");
      symlinkSync(target, link);
      expect(touchesProtectedConfig(bash(`echo hi > ${link}`), target)).toBe(
        false,
      );
    });

    test("an edit of an unrelated existing file is not protected", () => {
      const real = join(dir, "real");
      mkdirSync(real);
      const target = join(real, "settings.jsonc");
      writeFileSync(target, "{}");
      const other = join(dir, "other.txt");
      writeFileSync(other, "x");
      const pending = request({
        permission: "edit",
        patterns: [],
        metadata: { filepath: other },
        always: [],
      });
      expect(touchesProtectedConfig(pending, target)).toBe(false);
    });

    test("a protected path that does not exist still matches by its resolved path", () => {
      const missing = join(dir, "absent.jsonc");
      const pending = request({
        permission: "edit",
        patterns: [],
        metadata: { filepath: missing },
        always: [],
      });
      expect(touchesProtectedConfig(pending, missing)).toBe(true);
    });
  });
});
