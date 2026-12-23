// Reach of a write target from the directories its command may run in: a plain name is resolved lexically, anything else takes the full check, within a budget.

import { lstatSync, readdirSync } from "node:fs";
import { posix } from "node:path";
import { hasErrorCode } from "../../../utils/errno.ts";
import { nameOnDisk, reachesTarget } from "./protected-config-reach.ts";
import { within } from "./shell-pattern-segments.ts";

/** A name with no glob, brace, variable or `..` step: where it lands follows from the directory. */
const PLAIN_NAME = /^(?:(?!\.\.(?:\/|$))[^*?[\]{}$`~\\])+$/;
/** Longest resolved path the lexical check handles; longer ones take the full check, which routes. */
const MAX_PLAIN_PATH = 3500;
/** Full checks one request may spend before it is routed unchecked. */
const MAX_FULL_CHECKS = 3000;

/** What one request's checks share: the full checks spent and each directory's real path. */
export interface Work {
  full: number;
  real: Map<string, string>;
  /** Per directory, the targets a name below it could be inside. */
  near: Map<string, readonly string[]>;
  /** Per directory, its entries and whether each is a link; undefined when unreadable. */
  entries: Map<string, ReadonlyMap<string, boolean> | undefined>;
}

export function realOf(directory: string, work: Work): string {
  const known = work.real.get(directory);
  if (known !== undefined) return known;
  let real = directory;
  try {
    real = nameOnDisk(directory);
  } catch {
    // A directory that does not exist stands as stated.
  }
  work.real.set(directory, real);
  return real;
}

function nearTargets(
  directory: string,
  targets: readonly string[],
  work: Work,
): readonly string[] {
  const known = work.near.get(directory);
  if (known !== undefined) return known;
  const near = targets.filter(
    (target) => within(directory, target) || within(target, directory),
  );
  work.near.set(directory, near);
  return near;
}

/** The full check; past the budget the target counts as reaching. */
export function fullReach(
  target: string,
  directories: readonly string[],
  targets: readonly string[],
  work: Work,
): boolean {
  work.full += 1;
  return (
    work.full > MAX_FULL_CHECKS || reachesTarget(target, directories, targets)
  );
}

function entriesOf(
  directory: string,
  work: Work,
): ReadonlyMap<string, boolean> | undefined {
  if (work.entries.has(directory)) return work.entries.get(directory);
  let found: Map<string, boolean> | undefined;
  try {
    found = new Map(
      readdirSync(directory, { withFileTypes: true }).map((entry) => [
        entry.name,
        entry.isSymbolicLink(),
      ]),
    );
  } catch (error) {
    const isMissing =
      hasErrorCode(error, "ENOENT") || hasErrorCode(error, "ENOTDIR");
    found = isMissing ? new Map() : undefined;
  }
  work.entries.set(directory, found);
  return found;
}

/** Whether a link lies on the way to `name` below `directory`; a directory
 *  that cannot be listed or a path that cannot be read counts as one. */
function linkOnTheWay(directory: string, name: string, work: Work): boolean {
  const [first = "", ...rest] = name
    .split("/")
    .filter((part) => part !== "" && part !== ".");
  const entries = entriesOf(directory, work);
  if (entries === undefined) return true;
  const isLink = entries.get(first);
  if (isLink === undefined) return false;
  if (isLink) return true;
  let path = `${directory}/${first}`;
  for (const part of rest) {
    path = `${path}/${part}`;
    try {
      const found = lstatSync(path, { throwIfNoEntry: false });
      if (found === undefined) return false;
      if (found.isSymbolicLink()) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/** A plain name is resolved lexically against the directory and its real path;
 *  only a link on the way, or a path too long, needs the full check. */
function plainReach(
  name: string,
  directory: string,
  targets: readonly string[],
  work: Work,
): boolean {
  const real = realOf(directory, work);
  for (const base of real === directory ? [directory] : [directory, real]) {
    const near = nearTargets(base, targets, work);
    if (near.length === 0) continue;
    const path = posix.resolve(base, name);
    if (path.length > MAX_PLAIN_PATH)
      return fullReach(name, [directory], targets, work);
    if (near.some((target) => within(path, target))) return true;
  }
  return (
    linkOnTheWay(directory, name, work) &&
    fullReach(name, [directory], targets, work)
  );
}

export function reachFrom(
  target: string,
  candidates: readonly string[],
  targets: readonly string[],
  work: Work,
): boolean {
  if (!PLAIN_NAME.test(target))
    return fullReach(target, candidates, targets, work);
  return candidates.some((directory) =>
    plainReach(target, directory, targets, work),
  );
}

export function newWork(): Work {
  return { full: 0, real: new Map(), near: new Map(), entries: new Map() };
}
