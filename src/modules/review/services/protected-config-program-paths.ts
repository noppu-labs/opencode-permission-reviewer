// The full paths that a program names, read without the rules of a shell.

import { homedir } from "node:os";
import { reachesTarget } from "./protected-config-reach.ts";
import { fold } from "./shell-pattern-segments.ts";

const MAX_TEXT_LENGTH = 131072;
const MAX_PATHS = 2000;
const HOME_START = /(?:~|\$HOME|\$\{HOME\})(?=\/)/g;
/** What ends a path: a blank, or a sign of a programming language. */
const PATH_END = /[\s'"`,;:()[\]{}<>|&=*?$#\\!^]/;
const FULL_PATH = /\/[^\s'"`,;:()[\]{}<>|&=*?$#\\!^]+/g;

/** Whether `text` names one of `targets`, or a file below one, by its full path
 *  or by one from the home folder. Patterns and other variables are not
 *  expanded. A text too long to read in full counts as naming one. */
export function namesTarget(text: string, targets: readonly string[]): boolean {
  if (text.length > MAX_TEXT_LENGTH) return true;
  const stated = text.replace(HOME_START, () => homedir());
  const paths = new Set(stated.match(FULL_PATH));
  if (paths.size > MAX_PATHS) return true;
  const folded = fold(stated);
  return (
    targets.some((t) => PATH_END.test(t) && folded.includes(fold(t))) ||
    [...paths].some((path) => reachesTarget(path, [], targets))
  );
}
