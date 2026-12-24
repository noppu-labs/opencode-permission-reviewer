import { resolve } from "node:path";
import { withoutTrailingSlashes } from "../../../utils/trailing-slashes.ts";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import {
  patternReaches,
  reachesTarget,
  statedPaths,
  tooLong,
} from "./protected-config-reach.ts";
import { pathWords } from "./shell-path-words.ts";
import { within } from "./shell-pattern-segments.ts";
import { CommandText } from "./shell-written-paths.ts";

const MAX_PATH_WORDS = 2000;
const MAX_TEXT_LENGTH = 131072;
const QUOTES_AND_BACKSLASHES = /['"\\]/g;
const TMPDIR_PATH_USE = /\$(?:TMPDIR|\{TMPDIR\})(?=\/|\s|$)/g;
const TMPDIR_START = /^\$(?:TMPDIR|\{TMPDIR\})(?=\/|$)/;
const PLAIN_TMPDIR = /^\/[\w@%+:,./-]*$/;
const ASSIGNMENT = /^\w+\+?=/;
const SHELL_NAME = /[$`]/;
/** A command word that sets a variable whose name may come from an expansion. */
const SETS_UNSHOWN_NAME =
  /\b(?:export|declare|typeset|local|readonly|read|getopts|mapfile|readarray|env|trap)\b[^;|&\n\r]*[$`{*?]|\bprintf\s+-v\b[^;|&\n\r]*[$`{*?]/;

/** Whether a command of `parsed` has a name the text does not show. */
function namesUnshownCommand(parsed: ParsedCommand): boolean {
  const hidden = (word: string | undefined): boolean =>
    word !== undefined && SHELL_NAME.test(word);
  return (
    parsed.segments.some(({ tokens }) =>
      hidden(tokens.find(({ raw }) => !ASSIGNMENT.test(raw))?.raw),
    ) || parsed.effective.some((tokens) => hidden(tokens[0]?.raw))
  );
}

/** The process's TMPDIR without trailing slashes, when it is a plain full
 *  path, `parsed` is complete and shows no command name the text does not,
 *  every mention of TMPDIR in `texts` is a plain `$TMPDIR` or `${TMPDIR}`
 *  path use, and no word sets a variable under a name the text does not show. */
export function temporaryFolder(
  texts: readonly string[],
  parsed: ParsedCommand | undefined,
): string | undefined {
  const value = withoutTrailingSlashes(process.env.TMPDIR ?? "");
  if (!PLAIN_TMPDIR.test(value)) return undefined;
  if (parsed === undefined || parsed.analysisTruncated) return undefined;
  if (namesUnshownCommand(parsed)) return undefined;
  const bare = texts.join("\n").replace(QUOTES_AND_BACKSLASHES, "");
  if (/\$\{\(/.test(bare) || SETS_UNSHOWN_NAME.test(bare)) return undefined;
  return bare.replace(TMPDIR_PATH_USE, "").includes("TMPDIR")
    ? undefined
    : value;
}

/** Whether `text`, read as one path, reaches a target. Joined to each base
 *  under which it fits the length resolved on disk, it gets the full word
 *  check; every form, however long, is also resolved lexically and matched
 *  by pattern. */
function wholeReaches(
  text: string,
  bases: readonly string[],
  targets: readonly string[],
): boolean {
  const fits = (path: string): boolean => !tooLong(path, false);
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

/** Whether a path word of `text`, or `text` itself read as one path when
 *  it is not a command, reaches a target. A string or word list too long
 *  or too deeply nested to read in full counts as reaching. `command`
 *  marks shell text, whose `..` steps are counted per word and whose
 *  `$TMPDIR` at the start of a word has `folder`'s value. */
export function textReaches(
  text: string,
  bases: readonly string[],
  targets: readonly string[],
  command = false,
  folder?: string,
): boolean {
  if (text.length > MAX_TEXT_LENGTH) return true;
  const known = command ? folder : undefined;
  const words = pathWords(text)?.map((word) =>
    known === undefined ? word : word.replace(TMPDIR_START, () => known),
  );
  const whole = new CommandText(text);
  return (
    words === undefined ||
    words.length > MAX_PATH_WORDS ||
    (!command && wholeReaches(text, bases, targets)) ||
    words.some((word) => reachesTarget(word, bases, targets, whole))
  );
}
