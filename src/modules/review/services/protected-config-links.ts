// Where the links inside protected directories lead: a file outside them may be one of their files.

import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { hasErrorCode } from "../../../utils/errno.ts";
import { physicalPath } from "./protected-config-reach.ts";

/** Entries one look at the protected directories may read. */
const MAX_ENTRIES = 20_000;
/** Entries that following one link or opening one directory counts for, by
 *  the time it takes. */
const LOOKUP_COST = 10;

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

/** The directory to look into for `name`, a directory in `parent`. Of an
 *  installed package that is only its own `node_modules`: package managers put
 *  links to other places beside packages, not in them. */
function walkedPart(parent: string, name: string): string {
  const scope = basename(parent).startsWith("@") ? dirname(parent) : parent;
  const isPackage = basename(scope) === "node_modules" && !/^[@.]/.test(name);
  const path = join(parent, name);
  return isPackage ? join(path, "node_modules") : path;
}

/** Adds the links below `directory`; false when it could not be read in full. */
function visit(directory: string, walk: Walk): boolean {
  if (walk.seen.has(directory)) return true;
  walk.seen.add(directory);
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    return hasErrorCode(error, "ENOENT") || hasErrorCode(error, "ENOTDIR");
  }
  walk.left -= entries.length + LOOKUP_COST;
  if (walk.left < 0) return false;
  return entries.every((entry) => {
    if (entry.name === ".git") return true;
    if (entry.isDirectory())
      return visit(walkedPart(directory, entry.name), walk);
    if (!entry.isSymbolicLink()) return true;
    walk.left -= LOOKUP_COST;
    if (walk.left < 0) return false;
    const real = physicalPath(join(directory, entry.name));
    walk.found.add(real);
    return !isDirectory(real) || visit(real, walk);
  });
}

/** The real path of every link below `directories`, through linked directories
 *  too, but not in a `.git`. An entry that is a file adds nothing. Undefined
 *  when one of them cannot be read in full. */
export function linkTargetsIn(
  directories: readonly string[],
  maxEntries = MAX_ENTRIES,
): readonly string[] | undefined {
  const walk: Walk = { left: maxEntries, seen: new Set(), found: new Set() };
  return directories.every((directory) => visit(directory, walk))
    ? [...walk.found]
    : undefined;
}
