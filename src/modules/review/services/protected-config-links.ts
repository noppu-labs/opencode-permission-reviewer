// Where the links inside a protected directory lead, so that a file outside it that is really one of its files is recognised.

import { readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { physicalPath } from "./protected-config-reach.ts";

/** Entries one look at the protected directories may read. */
const MAX_ENTRIES = 20_000;

interface Walk {
  left: number;
  seen: Set<string>;
  found: Set<string>;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Whether to look inside `name`, a directory in `parent`. An installed
 *  package is not read: package managers put links to other places beside
 *  the packages, not in them. */
function isWalked(parent: string, name: string): boolean {
  const scope = /^@/.test(basename(parent)) ? join(parent, "..") : parent;
  return basename(scope) !== "node_modules" || /^@/.test(name);
}

/** Adds the links below `directory`; false when it could not be read in full. */
function visit(directory: string, walk: Walk): boolean {
  if (walk.seen.has(directory)) return true;
  walk.seen.add(directory);
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ENOTDIR";
  }
  walk.left -= entries.length;
  if (walk.left < 0) return false;
  return entries.every((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return !isWalked(directory, entry.name) || visit(path, walk);
    if (!entry.isSymbolicLink()) return true;
    const real = physicalPath(path);
    walk.found.add(real);
    return !isDirectory(real) || visit(real, walk);
  });
}

/** The real path of every link in `directories`, at any depth and through
 *  linked directories. Undefined when one of them cannot be read in full. */
export function linkTargetsIn(
  directories: readonly string[],
  maxEntries = MAX_ENTRIES,
): readonly string[] | undefined {
  const walk: Walk = { left: maxEntries, seen: new Set(), found: new Set() };
  return directories.every((directory) => visit(directory, walk))
    ? [...walk.found]
    : undefined;
}
