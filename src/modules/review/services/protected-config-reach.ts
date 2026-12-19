import { readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";
import { fold, leadReaches, segmentsReach } from "./shell-pattern-segments.ts";

const PARENT_STEP = /\/\.\.(?=\/|$)/;
const PARENT_STEPS = /\/\.\.(?=\/|$)/g;
const MAX_LINKS = 8;
/** Longest path resolved on disk; a longer one counts as reaching. */
export const MAX_PHYSICAL_LENGTH = 4096;
const MAX_PARENT_STEPS = 64;

/** Whether a shell word, which may hold glob characters, brace groups, `$`
 *  variables or substitutions, can name `directory` or something below it.
 *  Both arguments are absolute. */
export function patternReaches(path: string, directory: string): boolean {
  return segmentsReach(path, directory);
}

function physicalDirectory(path: string): string {
  try {
    return realpathSync(dirname(path));
  } catch {
    return dirname(path);
  }
}

function followExisting(path: string): string {
  let current = path;
  const tail: string[] = [];
  let links = 0;
  for (;;) {
    try {
      return join(realpathSync(current), ...tail);
    } catch {
      // not resolvable as a whole; fall through to link or parent handling
    }
    let link: string | undefined;
    try {
      link = readlinkSync(current);
    } catch {
      link = undefined;
    }
    if (link !== undefined) {
      links++;
      if (links > MAX_LINKS) return join(current, ...tail);
      current = resolve(physicalDirectory(current), link);
      continue;
    }
    const parent = dirname(current);
    if (parent === current) return join(current, ...tail);
    tail.unshift(basename(current));
    current = parent;
  }
}

/** The path with every symlink of its existing part followed, including
 *  those before a `..` step (the step then goes up from the link's target).
 *  A dangling link is followed too, since writing through it creates its
 *  target. Never throws. */
export function physicalPath(path: string): string {
  try {
    if (!isAbsolute(path)) return path;
    const step = PARENT_STEP.exec(path);
    if (step) {
      const parent = dirname(physicalPath(path.slice(0, step.index) || "/"));
      const rest = path.slice(step.index + step[0].length);
      return physicalPath(`${parent === "/" ? "" : parent}${rest}` || "/");
    }
    return followExisting(path);
  } catch {
    return path;
  }
}

/** Case-folded containment of `path` in `directory`, the directory itself
 *  included. */
export function within(path: string, directory: string): boolean {
  const rel = relative(fold(directory), fold(path));
  return rel === "" || !(isAbsolute(rel) || /^\.\.(\/|$)/.test(rel));
}

function configHome(): string {
  const value = process.env.XDG_CONFIG_HOME;
  return value && isAbsolute(value) ? value : join(homedir(), ".config");
}

/** Expands a leading `~`, `$HOME`, `${HOME}`, `$XDG_CONFIG_HOME`,
 *  `${XDG_CONFIG_HOME}` or `file:` URL. */
export function expandStart(value: string): string {
  if (value.startsWith("file:")) {
    try {
      return fileURLToPath(value);
    } catch {
      return value;
    }
  }
  return value
    .replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => homedir())
    .replace(/^(\$XDG_CONFIG_HOME|\$\{XDG_CONFIG_HOME\})(?=\/|$)/, () =>
      configHome(),
    );
}

function tooLong(path: string): boolean {
  return (
    path.length > MAX_PHYSICAL_LENGTH ||
    (path.match(PARENT_STEPS)?.length ?? 0) > MAX_PARENT_STEPS
  );
}

/** Whether a command word names, or by pattern, link or `..` step could
 *  reach, any of `targets`. Relative words are tried against each base. A
 *  path too long to resolve on disk counts as reaching. */
export function reachesTarget(
  word: string,
  bases: readonly string[],
  targets: readonly string[],
): boolean {
  const expanded = expandStart(word);
  const stated = isAbsolute(expanded)
    ? [expanded]
    : bases.map((base) => `${base.replace(/\/+$/, "")}/${expanded}`);
  for (const path of stated) {
    if (tooLong(path)) return true;
    const candidates = [resolve(path), physicalPath(resolve(path))];
    if (PARENT_STEP.test(path)) candidates.push(physicalPath(path));
    const hit = candidates.some((candidate) =>
      targets.some(
        (target) =>
          within(candidate, target) || patternReaches(candidate, target),
      ),
    );
    if (hit) return true;
  }
  return (
    !isAbsolute(expanded) &&
    targets.some((target) => leadReaches(expanded, target))
  );
}
