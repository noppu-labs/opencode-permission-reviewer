import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { expandHome } from "../../../modules/audit/services/audit.ts";
import { ensurePrivateDirectory } from "../../../utils/private-directory.ts";
import { removeAbandonedLocations } from "./abandoned-locations.ts";

type Context = Parameters<Plugin.Plugin["setup"]>[0];
type Activate = (ctx: Context) => Promise<() => Promise<void>>;
export const DEFAULT_REVIEWER_BASE =
  "~/.local/share/opencode/permission-reviewer-isolated-v2";
const KEY = "opencode-permission-reviewer.isolated-activation";
const symbol = Symbol.for(KEY);
const globals = globalThis as typeof globalThis & {
  [symbol]: Map<string, Activate> | undefined;
};
const activations: Map<string, Activate> =
  globals[symbol] ?? new Map<string, Activate>();
globals[symbol] = activations;
/** How often a live location's timestamp is refreshed. */
export const REFRESH_INTERVAL_MS = 60 * 60 * 1000;
const directories = new Map<string, ReturnType<typeof setInterval>>();
process.once("exit", () => {
  for (const [directory, timer] of directories) {
    clearInterval(timer);
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {
      // Nothing else removes this directory until a later scan finds it abandoned.
    }
  }
});

/** A host-loaded bootstrap registers only this backend's isolated hooks. */
export async function createIsolatedLocation(
  activate: Activate,
  base: string = DEFAULT_REVIEWER_BASE,
  refreshMs: number = REFRESH_INTERVAL_MS,
): Promise<{ directory: string; pluginID: string; release(): void }> {
  const root = await ensurePrivateDirectory(expandHome(base));
  // Not awaited: a slow scan must not delay a review. It never rejects.
  void removeAbandonedLocations(root).catch(() => {});
  const directory = await mkdtemp(
    join(root, `opencode-reviewer-${process.pid}-`),
  );
  // Keeps the timestamp fresh so a scan elsewhere (for example another PID
  // namespace sharing this base) never sees a live location as untouched.
  const timer = setInterval(() => {
    const now = new Date();
    utimes(directory, now, now).catch(() => {});
  }, refreshMs);
  timer.unref();
  const key = randomUUID();
  const pluginID = `permission-reviewer-isolation-${key}`;
  activations.set(key, async (ctx) => {
    if (ctx.location.directory !== directory)
      throw new Error("Reviewer isolation location mismatch");
    return activate(ctx);
  });
  // The local config only disables the config MCP loader, so servers that other plugins add
  // from code still reach this location. Global plugins set up before this one, so this
  // transform removes their servers, and a server added later fails the inventory check.
  // It registers before the activation lookup, so a reload after release() stays MCP-free.
  const source = `export default { id: ${JSON.stringify(pluginID)}, async setup(ctx) {
    await ctx.mcp.transform((editor) => {
      for (const [name] of editor.list()) editor.remove(name);
    });
    const activate = globalThis[Symbol.for(${JSON.stringify(KEY)})]?.get(${JSON.stringify(key)});
    if (!activate) return async () => {};
    return activate(ctx);
  } };`;
  try {
    await writeFile(join(directory, "index.js"), source, {
      flag: "wx",
      mode: 0o600,
    });
    await writeFile(
      join(directory, "package.json"),
      JSON.stringify({
        name: "permission-reviewer-isolation",
        private: true,
        type: "module",
        exports: "./index.js",
      }),
      { flag: "wx", mode: 0o600 },
    );
    await writeFile(
      join(directory, "opencode.json"),
      JSON.stringify({ plugins: ["-opencode.config.mcp", directory] }),
      { flag: "wx", mode: 0o600 },
    );
    directories.set(directory, timer);
    return {
      directory,
      pluginID,
      release: () => {
        clearInterval(timer);
        activations.delete(key);
      },
    };
  } catch (error) {
    clearInterval(timer);
    activations.delete(key);
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
