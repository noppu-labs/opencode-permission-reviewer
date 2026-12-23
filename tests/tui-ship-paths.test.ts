import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TUI_SHIP_PATHS } from "../scripts/tui-ship-paths.ts";

const src = join(import.meta.dir, "..", "src");

describe("TUI ship list", () => {
  it("names only files that exist under src/", () => {
    expect(
      TUI_SHIP_PATHS.filter((path) => !existsSync(join(src, path))),
    ).toEqual([]);
  });

  it("names each file once", () => {
    expect(
      TUI_SHIP_PATHS.filter(
        (path, index) => TUI_SHIP_PATHS.indexOf(path) !== index,
      ),
    ).toEqual([]);
  });

  it("holds no file that imports zod, which would slow every TUI start", () => {
    expect(
      TUI_SHIP_PATHS.filter((path) =>
        /from "zod/.test(readFileSync(join(src, path), "utf8")),
      ),
    ).toEqual([]);
  });
});
