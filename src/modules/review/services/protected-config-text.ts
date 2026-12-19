import { isAbsolute } from "node:path";
import {
  expandStart,
  MAX_PHYSICAL_LENGTH,
  reachesTarget,
} from "./protected-config-reach.ts";
import { pathWords } from "./shell-path-words.ts";

const MAX_PATH_WORDS = 2000;
const MAX_TEXT_LENGTH = 131072;

/** Whether `text`, read as one path and joined to a base when relative,
 *  stays within the length resolved on disk. A longer string is checked
 *  only word by word: as one path it would be routed for its length. */
function fitsOnePath(text: string, bases: readonly string[]): boolean {
  const expanded = expandStart(text);
  const base = isAbsolute(expanded)
    ? 0
    : Math.max(0, ...bases.map((dir) => dir.length + 1));
  return expanded.length + base <= MAX_PHYSICAL_LENGTH;
}

/** Whether a path word of `text`, or `text` itself when short enough to be
 *  one path, reaches a target. A string or word list too long or too deeply
 *  nested to read in full counts as reaching. */
export function textReaches(
  text: string,
  bases: readonly string[],
  targets: readonly string[],
): boolean {
  if (text.length > MAX_TEXT_LENGTH) return true;
  const words = pathWords(text);
  return (
    words === undefined ||
    words.length > MAX_PATH_WORDS ||
    (fitsOnePath(text, bases) && reachesTarget(text, bases, targets)) ||
    words.some((word) => reachesTarget(word, bases, targets))
  );
}
