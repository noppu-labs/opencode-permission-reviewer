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

interface LinkBudget {
  links: number;
}

function readLink(path: string): string | undefined {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
}

function realPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/** Continues from a link's target, unresolved, so a `..` step in it goes up
 *  physically too. */
function throughLink(
  current: string,
  link: string,
  tail: readonly string[],
  budget: LinkBudget,
): string | undefined {
  if (++budget.links > MAX_LINKS) return undefined;
  const from = isAbsolute(link) ? "" : `${physicalDirectory(current)}/`;
  return physical([`${from}${link}`, ...tail].join("/"), budget);
}

function followExisting(path: string, budget: LinkBudget): string | undefined {
  let current = path;
  const tail: string[] = [];
  for (;;) {
    const real = realPath(current);
    if (real !== undefined) return join(real, ...tail);
    const link = readLink(current);
    if (link !== undefined) return throughLink(current, link, tail, budget);
    const parent = dirname(current);
    if (parent === current) return join(current, ...tail);
    tail.unshift(basename(current));
    current = parent;
  }
}

function physical(path: string, budget: LinkBudget): string | undefined {
  const step = PARENT_STEP.exec(path);
  if (!step) return followExisting(resolve(path), budget);
  const head = physical(path.slice(0, step.index) || "/", budget);
  if (head === undefined) return undefined;
  const parent = dirname(head);
  const rest = path.slice(step.index + step[0].length);
  return physical(`${parent === "/" ? "" : parent}${rest}` || "/", budget);
}

/** `physicalPath`, or undefined when following it takes more than
 *  `MAX_LINKS` links in all. */
function linkedPath(path: string): string | undefined {
  try {
    return isAbsolute(path) ? physical(path, { links: 0 }) : path;
  } catch {
    return undefined;
  }
}

/** The path with every symlink of its existing part followed, including
 *  those before a `..` step (the step then goes up from the link's target).
 *  A dangling link is followed too, since writing through it creates its
 *  target, and a `..` step in the link's own target goes up physically as
 *  well. Never throws. */
export function physicalPath(path: string): string {
  return linkedPath(path) ?? path;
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

/** The word with a leading home or XDG form expanded, joined to each base
 *  when relative. */
export function statedPaths(word: string, bases: readonly string[]): string[] {
  const expanded = expandStart(word);
  return isAbsolute(expanded)
    ? [expanded]
    : bases.map((base) => `${base.replace(/\/+$/, "")}/${expanded}`);
}

/** Whether a command word names, or by pattern, link or `..` step could
 *  reach, any of `targets`. Relative words are tried against each base. A
 *  path too long to resolve on disk, or one that takes more than `MAX_LINKS`
 *  links, counts as reaching. */
export function reachesTarget(
  word: string,
  bases: readonly string[],
  targets: readonly string[],
): boolean {
  const expanded = expandStart(word);
  for (const path of statedPaths(word, bases)) {
    if (tooLong(path)) return true;
    const linked = [linkedPath(resolve(path))];
    if (PARENT_STEP.test(path)) linked.push(linkedPath(path));
    if (linked.includes(undefined)) return true;
    const candidates = [resolve(path), ...(linked as string[])];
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
