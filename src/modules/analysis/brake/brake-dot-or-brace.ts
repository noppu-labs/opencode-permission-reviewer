// Whether the parsed words of a request settle that its lone `.` words and its braces are only read: a folder, a filter or JSON, never a file the shell runs or a word it expands.

import { shellBasename } from "../shell/shell-lexer.ts";
import {
  indexSpans,
  type ShellSegment,
  type ShellToken,
} from "../shell/shell-token.ts";
import { ASSIGNMENT } from "../shell/shell-wrapper-options.ts";
import type { AnalyzedSegment } from "./brake-analyzed-segments.ts";
import {
  ACTING_WORDS,
  BODY_OPTIONS,
  DOT_READERS,
  GIT_DOT_READERS,
  PRINTED_OPTIONS,
  RUNNERS,
  TEXT_READERS,
} from "./brake-dot-or-brace-tables.ts";
import {
  holdsDotOrBrace,
  holdsLoneDot,
  leavesWordsOpen,
} from "./brake-request-scan.ts";
import { TRANSFER_OPTIONS } from "./brake-transfer-options.ts";
import { parseTransfer } from "./brake-transfer-parser.ts";

/** A `${NAME}` or a `%{field}`. */
const NAMED_FIELD = /[$%]\{\w+\}/g;

/** A command name written out, bare or in a system program folder. */
const WRITTEN_NAME =
  /^(?:\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?bin\/)?\w[\w.+-]*$/;

/** Whether the parsed request leaves open what its lone `.` words or its
 *  braces do. They are settled only when all of this holds: each `.` is an
 *  argument of a program that reads it, each brace is quoted and an argument
 *  of curl, wget or jq, every command name is written out, and no shell,
 *  program runner, function, alias or array takes part. */
export function unclearDotOrBrace(
  analyzed: AnalyzedSegment[],
  text: string,
): boolean {
  return (
    leavesWordsOpen(text) ||
    analyzed.some(
      (one) =>
        !namesOnlyPlainPrograms(one) ||
        one.effective.some(doesMoreThanRead) ||
        !settlesOwnWords(one),
    ) ||
    (analyzed.some(printsDotOrBrace) && !analyzed.every(readsTextOnly))
  );
}

/** The words the segment's commands and wrappers are named with. */
function commandNames({ effective, heads }: AnalyzedSegment): string[] {
  return [
    ...effective.map((command) => command[0]?.value ?? ""),
    ...heads.map(({ tokens, index }) => tokens[index]?.value ?? ""),
  ];
}

function namesOnlyPlainPrograms(one: AnalyzedSegment): boolean {
  return commandNames(one).every(
    (name) => WRITTEN_NAME.test(name) && !RUNNERS.has(shellBasename(name)),
  );
}

function doesMoreThanRead(command: readonly ShellToken[]): boolean {
  const acting = ACTING_WORDS.get(shellBasename(command[0]?.value ?? ""));
  return (
    acting !== undefined &&
    command.slice(1).some(({ value }) => acting.test(value))
  );
}

/** Whether every word of the segment with a lone `.` or a brace is an
 *  argument that its one command only reads. After a `)` the words may belong
 *  to the command around a substitution, and an assignment before the command
 *  may change what it does. */
function settlesOwnWords({ segment, effective }: AnalyzedSegment): boolean {
  const words = segment.tokens.filter(({ raw }) => holdsDotOrBrace(raw));
  if (words.length === 0) return true;
  const [command, ...others] = effective;
  if (command === undefined || others.length > 0) return false;
  if (segment.precededBy === ")" || isAssignedTo(segment, command))
    return false;
  const read = readWords(command);
  return words.every((word) => read.has(word));
}

/** Whether an assignment stands before `command` in `segment`. */
function isAssignedTo(
  { tokens }: ShellSegment,
  command: readonly ShellToken[],
): boolean {
  const [name] = command;
  const start = name === undefined ? 0 : tokens.indexOf(name);
  return tokens.slice(0, start).some(({ value }) => ASSIGNMENT.test(value));
}

/** The arguments of `command` whose lone `.` or brace it only reads. */
function readWords(command: readonly ShellToken[]): Set<ShellToken> {
  const name = command[0]?.value ?? "";
  const dots = readsDots(command);
  const quoted = new Set(
    name === "jq" ? command.slice(1) : sentWords(command, name),
  );
  return new Set(
    command
      .slice(1)
      .filter((word) =>
        word.value === "." ? dots : quoted.has(word) && !hasUnquotedBrace(word),
      ),
  );
}

function readsDots(command: readonly ShellToken[]): boolean {
  const name = command[0]?.value ?? "";
  return name === "git"
    ? GIT_DOT_READERS.has(command[1]?.value ?? "")
    : DOT_READERS.has(name);
}

function hasUnquotedBrace(word: ShellToken): boolean {
  return indexSpans(word).spans.some(
    ({ text, quoted }) => !quoted && text.includes("{"),
  );
}

/** The words that are the body a curl or wget sends, or a header or output
 *  format with named fields only. A brace anywhere else stays unclear: curl
 *  expands one in an address itself. */
function sentWords(command: readonly ShellToken[], name: string): ShellToken[] {
  if (name !== "curl" && name !== "wget") return [];
  const options = parseTransfer(command, TRANSFER_OPTIONS[name])?.options ?? [];
  return options
    .filter(
      ({ option, value }) =>
        option.long.some((long) => BODY_OPTIONS.has(long)) ||
        (option.long.some((long) => PRINTED_OPTIONS.has(long)) &&
          !value.replace(NAMED_FIELD, "").includes("{")),
    )
    .flatMap(({ word }) => command[word] ?? [])
    .filter(({ raw }) => !holdsLoneDot(raw));
}

/** Whether the segment is a jq whose program has a brace or a `.` in it. */
function printsDotOrBrace({ effective }: AnalyzedSegment): boolean {
  return effective.some(
    (command) =>
      command[0]?.value === "jq" &&
      command.some(({ raw, value }) => value !== "." && holdsDotOrBrace(raw)),
  );
}

function readsTextOnly(one: AnalyzedSegment): boolean {
  return (
    commandNames(one).every((name) => TEXT_READERS.has(shellBasename(name))) &&
    one.effective.every(hasKnownOptions)
  );
}

/** Whether `command` is no curl or wget, or one with known options only. */
function hasKnownOptions(command: readonly ShellToken[]): boolean {
  const name = shellBasename(command[0]?.value ?? "");
  if (name !== "curl" && name !== "wget") return true;
  return parseTransfer(command, TRANSFER_OPTIONS[name]) !== undefined;
}
