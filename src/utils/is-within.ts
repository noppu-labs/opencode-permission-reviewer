import { sep } from "node:path";

/** Whether `path` equals `root` or lives somewhere below it. */
export function isWithin(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}${sep}`);
}
