import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

/** Whether `expandHome` gives the same file whatever the working directory is. */
export function isAbsoluteOrHome(path: string): boolean {
  return path === "~" || path.startsWith("~/") || isAbsolute(path);
}

/** `~` and `~/x` under the home directory; any other path resolved against the
 *  working directory. */
export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return resolve(homedir(), path.slice(2));
  return resolve(path);
}
