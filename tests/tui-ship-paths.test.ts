import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { TUI_SHIP_PATHS } from "../scripts/tui-ship-paths.ts";
import { TUI_SHIP_FILES } from "./package-tui-files.ts";

const src = join(import.meta.dir, "..", "src");

describe("TUI ship list", () => {
  it("gives the package test the files the build copies", () => {
    expect(TUI_SHIP_FILES).toEqual(
      TUI_SHIP_PATHS.map((path) => `dist/tui/${path}`),
    );
  });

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
});
