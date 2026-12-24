import { resolve } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { withoutTrailingSlashes } from "../../../utils/trailing-slashes.ts";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import { readWord } from "../../analysis/reads/word-reading.ts";
import { withoutBodies } from "./protected-config-bodies.ts";
import {
  patternReaches,
  reachesTarget,
  statedPaths,
  tooLong,
  tooLongToCompare,
} from "./protected-config-reach.ts";
import { joinContinuedLines, pathWords } from "./shell-path-words.ts";
import { segmentsReach, within } from "./shell-pattern-segments.ts";
import { CommandText } from "./shell-written-paths.ts";

const MAX_PATH_WORDS = 2000;
const MAX_TEXT_LENGTH = 131072;
/** Quotes and backslashes; one after a `$` makes a text of what follows. */
const QUOTES = /(?<!\$)['"\\]/g;
const TMPDIR_PATH_USE = /\$(?:TMPDIR|\{TMPDIR\})(?=\/|\s|$)/g;
const TMPDIR_START = /^\$(?:TMPDIR|\{TMPDIR\})(?=\/|$)/;
const PLAIN_TMPDIR = /^\/[\w@%+:,./-]*$/;
/** An expansion, the variable, or a command that takes names as a reference,
 *  as a pattern or from its input. */
const NOT_PLAIN = /[$`]|TMPDIR|\b(?:declare|typeset|local|mapfile|readarray)\b/;

/** An innermost `$(…)`, backtick or `${…}` group. With a single quote in it, its
 *  end is not clear. */
const GROUP = /\$\([^()`']*\)|`[^()`']*`|\$\{[^{}()`']*\}/g;
const MAX_GROUP_DEPTH = 4;
/** What makes a path of a text with blanks when it is outside every group.
 *  After a variable's name, zsh reads `:s`, `:&` and others as a change of it. */
const NOT_TEXT = /[/(){}[\]`]|\$[^\s:$]*:[\w&]/;
/** A comment, a here-document, or a `.` that can be half of a `..` step: before a
 *  sign, or alone or after a value before a blank. */
const MAYBE_PATH = /#|<<|\.[^\w\s]|(?:\W|[$%][^\s$%]*)\.\s/;
/** What ends a word of a command that a text may hold. */
const WORD_END = /[\s;|&<>=]/;
const PIECE = /[^\s;|&<>=]+/g;

/** Whether `word` is not plain, or may stand for the name TMPDIR by a pattern
 *  or a group. A brace group can hold a blank or follow an option's letters. Of
 *  a group in round brackets, `word` may be only the first or the last part. One
 *  that takes too long to compare is unclear. */
function isUnclear(word: string): boolean {
  if (tooLongToCompare(word)) return true;
  const bare = word.replace(QUOTES, "").replace(TMPDIR_PATH_USE, "");
  if (NOT_PLAIN.test(bare) || /^[^{]*\{.*['"\\]/.test(word)) return true;
  const name = bare.replace(/^-+\w*|=.*/g, "").replace(/^.*\)(?=.)/, "*");
  const isPattern = /[*?[]|\{.|\w['"\\]*\(|\)./.test(word);
  return isPattern && segmentsReach(name, "TMPDIR");
}

/** The process's TMPDIR without trailing slashes, when it is a plain full path
 *  and the whole request only uses the variable, in words of its own shell. A
 *  here-document that `withoutBodies` cannot leave out may be a program, which
 *  can put the name together itself. */
export function temporaryFolder(
  { metadata: { command }, patterns, always }: PermissionRequest,
  parsed: ParsedCommand | undefined,
): string | undefined {
  const value = withoutTrailingSlashes(process.env.TMPDIR ?? "");
  if (!PLAIN_TMPDIR.test(value) || typeof command !== "string") return;
  if (parsed === undefined || parsed.analysisTruncated) return;
  const bare = withoutBodies(command, parsed);
  if (bare === undefined && joinContinuedLines(command).includes("<<")) return;
  const shown = joinContinuedLines(bare ?? command);
  const tokens = parsed.segments.flatMap((segment) => segment.tokens);
  const mayChange =
    [...patterns, ...always].some((text) => !command.includes(text)) ||
    shown.split(/[\s;|&<>]+/).some(isUnclear) ||
    tokens.some((t) => t.raw.includes("TMPDIR") && readWord(t)?.literal);
  return mayChange ? undefined : value;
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

const withoutQuotes = (text: string): string => text.replace(/['"\\]/g, "");

/** The pieces of a word that is a text with blanks, each also with the sign
 *  that ends it, or else the word. As no target has a blank, a path to one ends
 *  in the first piece, unless a `/`, a `..` step or a pattern goes on with it.
 *  What is not clear, groups nested too deep included, is one word. */
function textPieces(word: string): string[] {
  let outside = word;
  for (let depth = 0; depth < MAX_GROUP_DEPTH; depth++)
    outside = outside.replace(GROUP, (group) => "-".repeat(group.length));
  if (NOT_TEXT.test(outside) || MAYBE_PATH.test(word)) return [word];
  return [...outside.matchAll(PIECE)].flatMap(({ index, 0: { length } }) =>
    [length, length + 1].map((end) =>
      withoutQuotes(word.slice(index, index + end)),
    ),
  );
}

/** How often `part` stands in `text`, places that overlap included. */
function countOf(text: string, part: string): number {
  let count = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1))
    count++;
  return count;
}

/** Tells whether a word is a whole string in double quotes at every place where
 *  `text` shows it once quotes and backslashes are out. At any other place, or
 *  when it is found nowhere, a sign that is no longer there may have hidden the
 *  end of a group. */
function isOneString(text: string): (word: string) => boolean {
  const bare = withoutQuotes(text);
  return (word: string): boolean => {
    const strings = countOf(text, `"${word}"`);
    return strings > 0 && strings === countOf(bare, withoutQuotes(word));
  };
}

/** Whether a path word of `text`, or `text` itself read as one path when
 *  it is not a command, reaches a target. A string or word list too long
 *  or too deeply nested to read in full counts as reaching. `command`
 *  marks shell text, whose `..` steps are counted per word and whose
 *  `$TMPDIR` at the start of a word has `folder`'s value. There a word that
 *  is a text with blanks counts only when one of its pieces reaches too. */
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
  if (
    words === undefined ||
    words.length > MAX_PATH_WORDS ||
    (!command && wholeReaches(text, bases, targets))
  )
    return true;
  const whole = new CommandText(text);
  const reaches = (word: string): boolean =>
    reachesTarget(word, bases, targets, whole);
  if (!command || targets.some((target) => WORD_END.test(target)))
    return words.some(reaches);
  const isString = isOneString(text);
  const pieces = new Set(
    words
      .filter(reaches)
      .flatMap((word) => (isString(word) ? textPieces(word) : [word])),
  );
  return pieces.size > MAX_PATH_WORDS || [...pieces].some(reaches);
}
