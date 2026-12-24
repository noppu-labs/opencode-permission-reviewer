import { readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { withoutTrailingSlashes } from "../../../utils/trailing-slashes.ts";
import { leadReaches } from "./shell-lead-reach.ts";
import { segmentsReach, within } from "./shell-pattern-segments.ts";
import type { CommandText } from "./shell-written-paths.ts";

const PARENT_STEP = /\/\.\.(?=\/|$)/;
const PARENT_STEPS = /\/\.\.(?=\/|$)/g;
const MAX_LINKS = 8;
/** Longest path resolved on disk; a longer path word counts as reaching. */
const MAX_PHYSICAL_LENGTH = 4096;
const MAX_PARENT_STEPS = 64;
/** For each `[` a word may be read to its end, so more take too long. */
const MAX_BRACKETS = 16;

/** Whether a shell word, which may hold glob characters, brace groups, `$`
 *  variables or substitutions, can name `directory` or something below it.
 *  Both arguments are absolute. */
export function patternReaches(path: string, directory: string): boolean {
  return segmentsReach(path, directory);
}

/** Where macOS keeps the user's files; `/Users` and others are a second name
 *  for what is in it. */
const DATA_VOLUME = /^\/System\/Volumes\/Data(?=\/)/;

/** The one name on disk of an existing `path`, whatever other spelling macOS
 *  takes for it. Bun gives that name by itself. Node needs `native` for letters
 *  and case, and leaves the data volume in. Throws when nothing is there. */
export function nameOnDisk(path: string): string {
  return realpathSync.native(path).replace(DATA_VOLUME, "");
}

function physicalDirectory(path: string): string {
  try {
    return nameOnDisk(dirname(path));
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
    return nameOnDisk(path);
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

/** Follows the symlinks in the existing part of `path`, including those
 *  before a `..` step (which then goes up from the link's target). A
 *  dangling link is followed too, since writing through it creates its
 *  target. Never throws. */
export function physicalPath(path: string): string {
  return linkedPath(path) ?? path;
}

function configHome(): string {
  const value = process.env.XDG_CONFIG_HOME;
  return value && isAbsolute(value) ? value : join(homedir(), ".config");
}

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

/** Whether `path` is too long, or with `steps` has too many `..` steps, to
 *  resolve on disk. */
export function tooLong(path: string, steps = true): boolean {
  return (
    path.length > MAX_PHYSICAL_LENGTH ||
    (steps && (path.match(PARENT_STEPS)?.length ?? 0) > MAX_PARENT_STEPS)
  );
}

/** Whether comparing `word` as a pattern with a name takes too long. */
export function tooLongToCompare(word: string): boolean {
  return tooLong(word, false) || word.split("[").length > MAX_BRACKETS + 1;
}

export function statedPaths(word: string, bases: readonly string[]): string[] {
  const expanded = expandStart(word);
  return isAbsolute(expanded)
    ? [expanded]
    : bases.map((base) => `${withoutTrailingSlashes(base)}/${expanded}`);
}

/** The physical forms of `path`: resolved lexically first, and as written
 *  when it has a `..` step, which then goes up from a link's target.
 *  Undefined when one of them takes more than `MAX_LINKS` links. */
function linkedForms(path: string): string[] | undefined {
  const forms = PARENT_STEP.test(path)
    ? [resolve(path), path]
    : [resolve(path)];
  const linked: string[] = [];
  for (const form of forms) {
    const followed = linkedPath(form);
    if (followed === undefined) return undefined;
    linked.push(followed);
  }
  return linked;
}

/** Whether a command word could reach any of `targets` by name, pattern,
 *  link or `..` step. Relative words are tried against each base. A path
 *  longer than `MAX_PHYSICAL_LENGTH`, with more than `MAX_PARENT_STEPS` `..`
 *  steps, or needing more than `MAX_LINKS` links counts as reaching. `command` is
 *  the text that the word is from. */
export function reachesTarget(
  word: string,
  bases: readonly string[],
  targets: readonly string[],
  command?: CommandText,
): boolean {
  const expanded = expandStart(word);
  for (const path of statedPaths(word, bases)) {
    if (tooLong(path)) return true;
    const linked = linkedForms(path);
    if (linked === undefined) return true;
    const candidates = [resolve(path), ...linked];
    const hit = candidates.some((candidate) =>
      targets.some(
        (target) =>
          within(candidate, target) || patternReaches(candidate, target),
      ),
    );
    if (hit) return true;
  }
  return !isAbsolute(expanded) && leadReaches(expanded, targets, command);
}
