/**
 * Ship the TUI entry as raw TypeScript/TSX (not a prebundled JS file).
 *
 * OpenCode's host compiles plugin `.tsx` with its own babel-preset-solid
 * pipeline and rewrites `solid-js` / `@opentui/*` imports onto the single
 * embedded runtime. A tsup/esbuild bundle of the same sources produces JSX
 * shapes the host renderer does not consume, so the overlay never paints
 * even though the module loads cleanly. Working TUI plugins ship raw TSX
 * for this reason.
 *
 * Only the TUI graph listed in tui-ship-paths.ts is copied, including the
 * shared config loader but not the server engine.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { TUI_SHIP_PATHS } from "./tui-ship-paths.ts";

const root = join(import.meta.dir, "..");
const out = join(root, "dist", "tui");

const files = TUI_SHIP_PATHS.map((path) => [`src/${path}`, path] as const);

rmSync(out, { recursive: true, force: true });

for (const [from, to] of files) {
  const dest = join(out, to);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(join(root, from), dest);
}

// Fail the build when the curated graph omits a runtime dependency. The host
// compiles these sources at runtime, so a missing file would otherwise escape
// the build and surface only when OpenCode starts. Bun's scanner deliberately
// excludes type-only imports, which do not need a shipped runtime module.
const ts = new Bun.Transpiler({ loader: "ts" });
const tsx = new Bun.Transpiler({ loader: "tsx" });
for (const [, to] of files) {
  const source = readFileSync(join(out, to), "utf8");
  const imports = (to.endsWith(".tsx") ? tsx : ts).scan(source).imports;
  for (const imported of imports) {
    if (!imported.path.startsWith(".")) continue;
    const dependency = resolve(dirname(join(out, to)), imported.path);
    if (!existsSync(dependency)) {
      throw new Error(
        `Missing TUI dependency ${imported.path} imported by ${to}`,
      );
    }
  }
}
