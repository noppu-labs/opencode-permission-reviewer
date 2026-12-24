// The commands beside a here-document, one by one: their name and words, what they may take, and whether one may start a shell.

import { LEADING_WORD } from "../../analysis/reads/command-lines.ts";
import { shellBasename } from "../../analysis/shell/shell-lexer.ts";
import { STDIN_SCRIPT_SHELLS } from "../../analysis/shell/shell-lexer-tables.ts";
import {
  normalizeShellRedirections,
  type ShellRedirection,
} from "../../analysis/shell/shell-redirections.ts";
import type {
  ShellSegment,
  ShellToken,
} from "../../analysis/shell/shell-token.ts";
import { segmentsReach } from "./shell-pattern-segments.ts";

export const wordSet = (text: string): ReadonlySet<string> =>
  new Set(text.split(" "));

/** Programs that run a script of their own language, not shell text. */
export const INTERPRETERS: ReadonlySet<string> = wordSet(
  "python python3 node bun",
);
/** A plain name whose ending says that the file holds no shell text. Formats
 *  that may hold commands, such as JSON and YAML, are not among them. */
export const TEXT_FILE =
  /^[\w@./][\w@%+:,./=-]*\.(?:md|txt|csv|html|css|sql|[cm]?[jt]sx?|py|rb|go|rs)$/;

/** Words that may make a shell read a text or a file, also inside another
 *  word, such as a script given in quotes. */
const RUNS_TEXT = new Set([
  ...STDIN_SCRIPT_SHELLS,
  ...wordSet("fish source eval ssh alias trap env xargs parallel"),
]);
/** Words that change what a later name or descriptor stands for. */
const CHANGES_NAMES = wordSet(
  "function exec declare typeset hash enable autoload",
);
/** Variables that choose which program runs, or a program that one starts. */
const CHOOSING =
  "PATH|ENV|SHELL|[A-Z_]*PAGER|[A-Z_]*EDITOR|(?:BASH|GIT|LD|DYLD|LESS)[A-Z_]*|(?:NODE|BUN)_OPTIONS";
const SETS_CHOOSING = new RegExp(`^(?:${CHOOSING})\\+?=`, "i");
/** Such a name alone, as `read`, `for` and `printf -v` take it. */
const NAMES_CHOOSING = new RegExp(`^(?:path|${CHOOSING})$`);
/** zsh keeps its aliases, functions and known programs in tables. */
const SETS_ENTRY = /^[A-Za-z_]\w*\[[^\]]*\]\+?=/;
export const ASSIGNMENT = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/;

/** One command without the words before its name. */
export interface SimpleCommand {
  /** As written; empty when there is none. */
  name: string;
  words: readonly ShellToken[];
  redirections: readonly ShellRedirection[];
}

export function readSimpleCommand(tokens: ShellToken[]): SimpleCommand {
  const split = normalizeShellRedirections(tokens);
  const start = split.tokens.findIndex(
    ({ raw }) => !LEADING_WORD.has(raw) && !ASSIGNMENT.test(raw),
  );
  const [name, ...words] = start === -1 ? [] : split.tokens.slice(start);
  return { name: name?.raw ?? "", words, redirections: split.redirections };
}

export const isPipe = (separator: string | undefined): boolean =>
  separator === "|" || separator === "|&";

/** Letters that a file system may take for the same one become the same. */
export const foldName = (text: string): string =>
  text.normalize("NFKC").toUpperCase().toLowerCase();

/** Whether a word holds one of `names`, or a pattern that may match it. The
 *  names are folded. */
export function namesFile(
  { value }: ShellToken,
  names: readonly string[],
): boolean {
  const text = foldName(value.replace(/['"\\]/g, ""));
  // A character class holds the same signs that end a name elsewhere.
  const parts = [...text.split(/[\s/]+/), ...text.split(/[\s/=:;|&()<>]+/)];
  return names.some(
    (name) =>
      text.includes(name) || parts.some((part) => segmentsReach(part, name)),
  );
}

/** Commands that copy, rename or print files of a folder, so they may take a
 *  written file without naming it. */
const TAKES_FOLDER = wordSet(
  "cp mv ln rsync scp ditto install tar zip cpio pax rename grep egrep fgrep rg diff find fd awk gawk mawk nawk",
);
/** The git commands that neither print a file nor give it another name. */
const GIT_KEEPS = wordSet(
  "status add commit rm push fetch pull checkout switch",
);
/** A program among the options may put a file's name together. */
const INLINE_NAME = /^(?:python|perl|ruby|php|node|bun|deno|lua)[\d.]*$/;
const INLINE_OPTION = /^(?:-\w*[ceEpr]|--(?:eval|print))/;
const INLINE_WORD = /^(?:-\w*[ceE]|--eval(?:=.*)?)$/s;

/** Whether a command may take a written file that it does not name. */
export function takesUnnamed({ name, words }: SimpleCommand): boolean {
  const tool = shellBasename(name);
  if (TAKES_FOLDER.has(tool)) return true;
  if (tool === "git") return !GIT_KEEPS.has(words[0]?.raw ?? "");
  const inline = INLINE_NAME.test(tool) ? INLINE_OPTION : INLINE_WORD;
  return words.some(({ value }) => inline.test(value));
}

/** `source` in its short form, also in quotes. */
const DOT = /^["'\\]*\.["']*$/;
/** A name with a variable, a substitution or a pattern. */
const UNKNOWN_NAME = /[$`*?[{]/;

const mayRunWord = ({ raw, value }: ShellToken): boolean =>
  SETS_CHOOSING.test(raw) ||
  SETS_ENTRY.test(raw) ||
  NAMES_CHOOSING.test(value) ||
  CHANGES_NAMES.has(value) ||
  // A version may follow the name, as in `ksh93`.
  foldName(value)
    .split(/[^\w.+-]+/)
    .some((word) => RUNS_TEXT.has(word.replace(/[\d.-]+$/, "")));

/** Whether a command may start a shell or a program that the text does not
 *  show, whatever files it names. */
export function mayBeShell({ tokens, endedBy }: ShellSegment): boolean {
  const { name } = readSimpleCommand(tokens);
  // `$(` is a substitution. After other words, `(` starts a function, a glob
  // group, a list or a pipe to a program.
  const opens = endedBy === "(" && !/^$|\$$/.test(tokens.at(-1)?.raw ?? "");
  const isTest = name === "[" || name === "[[";
  return (
    opens ||
    DOT.test(name) ||
    (!isTest && UNKNOWN_NAME.test(name)) ||
    tokens.some(mayRunWord)
  );
}
