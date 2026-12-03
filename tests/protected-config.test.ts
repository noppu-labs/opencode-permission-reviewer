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

  test("strings one level deep in metadata objects and arrays are checked", () => {
    const nested = request({
      permission: "edit",
      patterns: [],
      metadata: { target: { path: GLOBAL } },
      always: [],
    });
    expect(touchesProtectedConfig(nested, GLOBAL)).toBe(true);
    const listed = request({
      permission: "edit",
      patterns: [],
      metadata: { paths: ["a.ts", GLOBAL] },
      always: [],
    });
    expect(touchesProtectedConfig(listed, GLOBAL)).toBe(true);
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
