import { homedir } from "node:os";
import { resolve } from "node:path";

/** `~` and `~/x` under the home directory; any other path resolved against the
 *  working directory. */
export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return resolve(homedir(), path.slice(2));
  return resolve(path);
}
