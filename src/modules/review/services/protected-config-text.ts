import { resolve } from "node:path";
import {
  patternReaches,
  reachesTarget,
  statedPaths,
  tooLong,
} from "./protected-config-reach.ts";
import { changesDirectory } from "./shell-lead-reach.ts";
import { pathWords } from "./shell-path-words.ts";
import { within } from "./shell-pattern-segments.ts";

const MAX_PATH_WORDS = 2000;
const MAX_TEXT_LENGTH = 131072;

/** Whether `text`, read as one path, reaches a target. Joined to each base
 *  under which it fits the length resolved on disk, and for a command its
 *  `..` steps too, it gets the full word check, so a single path with too
 *  many steps counts as reaching; every form, however long, is also
 *  resolved lexically and matched by pattern. */
function wholeReaches(
  text: string,
  bases: readonly string[],
  targets: readonly string[],
  command: boolean,
): boolean {
  const fits = (path: string): boolean => !tooLong(path, command);
  const fitting = bases.filter((base) => statedPaths(text, [base]).every(fits));
  if (
    statedPaths(text, fitting).every(fits) &&
    reachesTarget(text, fitting, targets)
  ) {
    return true;
  }
  return statedPaths(text, bases).some((path) => {
    const lexical = resolve(path);
    return targets.some(
      (target) => within(lexical, target) || patternReaches(lexical, target),
    );
  });
}

/** Whether a path word of `text`, or `text` itself read as one path,
 *  reaches a target. A string or word list too long or too deeply
 *  nested to read in full counts as reaching. `command` marks shell text,
 *  whose `..` steps are counted per word. */
export function textReaches(
  text: string,
  bases: readonly string[],
  targets: readonly string[],
  command = false,
): boolean {
  if (text.length > MAX_TEXT_LENGTH) return true;
  const words = pathWords(text);
  const moves = changesDirectory(text.replace(/['"\\]/g, ""));
  return (
    words === undefined ||
    words.length > MAX_PATH_WORDS ||
    wholeReaches(text, bases, targets, command) ||
    words.some((word) => reachesTarget(word, bases, targets, moves))
  );
}
