// What the other commands of a line do with the files that its here-documents write.

import { posix } from "node:path";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import { outputsOf } from "../../analysis/reads/outputs.ts";
import { readOnlyCommand } from "../../analysis/reads/read-only-command.ts";
import { MOVES } from "../../analysis/reads/tools.ts";
import { readWord } from "../../analysis/reads/word-reading.ts";
import { shellBasename } from "../../analysis/shell/shell-lexer.ts";
import { isSubstitutionSegment } from "../../analysis/shell/shell-substitution-lex.ts";
import type {
  ShellSegment,
  ShellToken,
} from "../../analysis/shell/shell-token.ts";
import {
  ASSIGNMENT,
  foldName,
  INTERPRETERS,
  isPipe,
  namesFile,
  readSimpleCommand,
  type SimpleCommand,
  TEXT_FILE,
  takesUnnamed,
  wordSet,
} from "./protected-config-body-commands.ts";

/** Words of a group of commands, whose redirections and pipe count for each. */
const GROUPING = wordSet(
  "{ } if then elif else fi for while until do done case esac select repeat foreach end",
);
/** Settings with which git starts a program, or the command that sets them. */
const GIT_SETTINGS = /^config$|(?:^|\/)\.git(?:config|attributes|\/|$)/;
/** One `d` or `s/x/y/` for all lines, one line or the lines with a pattern. */
const SED_EDIT =
  /^(?:(?:\d+|\$|\/(?:[^/\\\n]|\\[^\n])+\/)d|\d*s\/(?:[^/\\\n]|\\[^\n])+\/(?:[^/\\\n]|\\[^\n])*\/g?)$/;

/** `bun x.ts` and the like, where `x.ts` is a written file. */
function runsScript(
  { name, words }: SimpleCommand,
  files: readonly string[],
): boolean {
  if (!INTERPRETERS.has(name)) return false;
  const [first, second] = words.map(({ value }) => value);
  const isLong = name === "bun" && (first === "run" || first === "test");
  const script = (isLong ? second : first) ?? "";
  const ending = name.startsWith("python") ? /\.py$/ : /\.[cm]?[jt]sx?$/;
  return (
    ending.test(script) &&
    files.some((file) => posix.normalize(file) === posix.normalize(script))
  );
}

/** `sed -i` with one plain edit of one text file. */
function editsPlainly([option, ...rest]: readonly ShellToken[]): boolean {
  if (option?.raw !== "-i") return false;
  const [script, file, ...more] = rest[0]?.value === "" ? rest.slice(1) : rest;
  return (
    script !== undefined &&
    readWord(script)?.literal === true &&
    SED_EDIT.test(script.value) &&
    TEXT_FILE.test(file?.value ?? "") &&
    more.length === 0
  );
}

/** A small edit in place, a commit or a removal. */
function keepsFile({ name, words }: SimpleCommand): boolean {
  if (name === "sed") return editsPlainly(words);
  if (name === "git") return /^(?:add|commit|rm)$/.test(words[0]?.raw ?? "");
  return name === "rm";
}

const hasWord = (
  segments: readonly ShellSegment[],
  test: (token: ShellToken) => boolean,
): boolean => segments.some(({ tokens }) => tokens.some(test));

/** The commands of a line, with what each one's output goes to. */
export class BodyUses {
  readonly #parsed: ParsedCommand;
  readonly #text: string;
  readonly #files: readonly string[];
  readonly #names: readonly string[];
  /** The part from the first to the last command that belongs to a group or a
   *  substitution. It is read as one. */
  readonly #first: number;
  readonly #last: number;

  /** `text` is the command without its here-documents, and `files` are the
   *  files that they are written to. */
  constructor(parsed: ParsedCommand, text: string, files: readonly string[]) {
    this.#parsed = parsed;
    this.#text = text;
    this.#files = files;
    this.#names = files.map((file) => foldName(shellBasename(file)));
    const grouped = parsed.segments.map(
      (segment, index, all) =>
        /^[()]$/.test(segment.endedBy ?? "") ||
        /^[()]$/.test(segment.precededBy ?? "") ||
        all.slice(index, index + 2).some(isSubstitutionSegment) ||
        segment.tokens.some(({ raw }) => GROUPING.has(raw)),
    );
    this.#first = grouped.indexOf(true);
    this.#last = grouped.lastIndexOf(true);
  }

  isGrouped(index: number): boolean {
    return this.#first !== -1 && index >= this.#first && index <= this.#last;
  }

  /** The command at `index` with everything that it is piped into. */
  #withPipe(index: number): readonly ShellSegment[] {
    const { segments } = this.#parsed;
    const start = this.isGrouped(index) ? this.#first : index;
    let end = this.isGrouped(index) ? this.#last : index;
    while (isPipe(segments[end + 1]?.precededBy))
      end = this.isGrouped(end + 1) ? this.#last : end + 1;
    return segments.slice(start, end + 1);
  }

  #isNamed = (token: ShellToken): boolean => namesFile(token, this.#names);

  /** Whether `segments` are shown to only read, and to print to no file. */
  #onlyPrints(segments: readonly ShellSegment[]): boolean {
    const found = readOnlyCommand(this.#text, {
      ...this.#parsed,
      segments: [...segments],
      heredocs: [],
      stdinCode: false,
    });
    if (found === undefined || found.outputs.length > 0) return false;
    // In another folder, or with other settings, git may start a program.
    const mayStart = ({ value }: ShellToken): boolean =>
      MOVES.has(value) || GIT_SETTINGS.test(value);
    if (found.readsRepository && hasWord(this.#parsed.segments, mayStart))
      return false;
    // A variable that takes a file's text hands it to the other commands.
    const isSet = ({ raw }: ShellToken): boolean =>
      raw === "read" || ASSIGNMENT.test(raw);
    return !(hasWord(segments, isSet) && hasWord(segments, this.#isNamed));
  }

  #keepsFile(index: number, command: SimpleCommand): boolean {
    if (this.isGrouped(index) || !keepsFile(command)) return false;
    if (outputsOf(command.redirections)?.length !== 0) return false;
    const [, ...tail] = this.#withPipe(index);
    return tail.length === 0 || this.#onlyPrints(tail);
  }

  /** Whether the command at `index` may hand a written file to a shell or to
   *  a program that the text does not show. A folder that holds the file does
   *  not count as its name. */
  mayHandOn(index: number): boolean {
    const { tokens } = this.#parsed.segments[index] as ShellSegment;
    const command = readSimpleCommand(tokens);
    const mayTake =
      takesUnnamed(command) ||
      tokens.some((token) => /[$`]/.test(token.value) || this.#isNamed(token));
    return (
      mayTake &&
      !runsScript(command, this.#files) &&
      !this.#keepsFile(index, command) &&
      !this.#onlyPrints(this.#withPipe(index))
    );
  }
}
