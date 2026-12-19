import {
  MAX_PHYSICAL_LENGTH,
  reachesTarget,
} from "./protected-config-reach.ts";
import { pathWords } from "./shell-path-words.ts";

const MAX_PATH_WORDS = 2000;
const MAX_TEXT_LENGTH = 131072;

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
    (text.length <= MAX_PHYSICAL_LENGTH &&
      reachesTarget(text, bases, targets)) ||
    words.some((word) => reachesTarget(word, bases, targets))
  );
}
