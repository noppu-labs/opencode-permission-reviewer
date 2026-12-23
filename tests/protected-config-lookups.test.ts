import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outsideOf } from "../src/modules/review/services/protected-config-edits.ts";
import { linkTargetsIn } from "../src/modules/review/services/protected-config-links.ts";
import { physicalPath } from "../src/modules/review/services/protected-config-reach.ts";

const REACH: string = new URL(
  "../src/modules/review/services/protected-config-reach.ts",
  import.meta.url,
).href;

/** What Node gives for the paths, or undefined when it is not installed or
 *  too old to run TypeScript. */
function underNode(paths: readonly string[]): unknown {
  const code = `import { physicalPath } from ${JSON.stringify(REACH)};
    console.log(JSON.stringify(${JSON.stringify(paths)}.map(physicalPath)));`;
  const run = spawnSync("node", ["--input-type=module", "-e", code], {
    encoding: "utf8",
  });
  return run.status === 0 ? JSON.parse(run.stdout) : undefined;
}

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "lookups-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the real path of a file", () => {
  test("is the same under Node, also in the other spellings macOS takes", () => {
    const directory = join(root, ".config", "opencode");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "a.json"), "");
    symlinkSync(directory, join(root, "link"));
    const paths = [
      join(directory, "a.json"),
      join(directory, "new.json"),
      join(root, "link", "a.json"),
      join(root, "link", "..", "a.json"),
      join(root, ".CONFIG", "OpenCode", "A.json"),
      join(root, ".con\ufb01g", "opencode", "new.json"),
      `/System/Volumes/Data${directory}/a.json`,
    ];
    const found = paths.map(physicalPath);
    expect(found[2]).toBe(join(directory, "a.json"));
    if (process.platform === "darwin")
      expect(found.slice(4)).toEqual([
        join(directory, "a.json"),
        join(directory, "new.json"),
        join(directory, "a.json"),
      ]);
    const node = underNode(paths);
    if (node !== undefined) expect(node).toEqual(found);
  });

  test("is one name for two paths of one file", () => {
    const target = join(root, "conf");
    mkdirSync(target);
    const outside = outsideOf({ targets: [target], named: () => [] });
    expect(outside(join(root, "other"))).toBe(true);
    expect(outside(join(target, "a"))).toBe(false);
    if (process.platform !== "darwin") return;
    expect(outside(join(root, "CONF", "a"))).toBe(false);
    expect(outside(`/System/Volumes/Data${target}/a`)).toBe(false);
  });
});

describe("the links in the protected directories", () => {
  test("cannot be told past a number of links", () => {
    for (let index = 0; index < 30; index++)
      symlinkSync(join(root, "real"), join(root, `link-${index}`));
    expect(readdirSync(root)).toHaveLength(30);
    expect(linkTargetsIn([root])).toEqual([join(root, "real")]);
    expect(linkTargetsIn([root], 300)).toBeUndefined();
  });
});
