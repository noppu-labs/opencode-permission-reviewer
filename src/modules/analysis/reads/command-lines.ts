// Puts the words of each simple command back together: the lexer cuts a command at the parentheses of a substitution.

import type { ParsedCommand } from "../capability/models/capability-types.ts";
import { substitutionBodyOf } from "../shell/shell-substitution-lex.ts";
import type { ShellSegment, ShellToken } from "../shell/shell-token.ts";

/** Words before a command that only say when it runs. */
export const LEADING_WORD: ReadonlySet<string> = new Set(
  "then do else elif if while until ! { time".split(" "),
);
/** Stands for the file that `<(…)` hands to a command. */
const PIPE_FILE = "/dev/fd/63";

interface Frame {
  /** The words of the command that holds the substitution; undefined for a
   *  subshell. */
  outer: ShellToken[] | undefined;
}

interface Builder {
  lines: ShellToken[][];
  words: ShellToken[];
  frames: Frame[];
  /** A `(` was read and nothing after it. */
  justOpened: boolean;
}

function flush(builder: Builder): void {
  if (builder.words.length > 0) builder.lines.push(builder.words);
  builder.words = [];
}

/** Opens what the `(` after the words so far starts. False for a form that
 *  is not modelled: `((`, `$((`, an array, a function or a `case` pattern. */
function open(builder: Builder): boolean {
  if (builder.words.every(({ raw }) => LEADING_WORD.has(raw)))
    builder.words = [];
  const { words } = builder;
  const last = words.at(-1);
  if (last === undefined) {
    if (builder.justOpened) return false;
    builder.frames.push({ outer: undefined });
    builder.justOpened = true;
    return true;
  }
  if (last.raw === "<")
    words[words.length - 1] = { raw: PIPE_FILE, value: PIPE_FILE };
  else if (!/(?:^|[^\\$])\$$/.test(last.raw)) return false;
  builder.frames.push({ outer: words });
  builder.words = [];
  builder.justOpened = true;
  return true;
}

function close(builder: Builder): boolean {
  flush(builder);
  const frame = builder.frames.pop();
  if (frame === undefined) return false;
  builder.words = frame.outer ?? [];
  return true;
}

/** Adds one segment. False for a form that is not modelled. */
function add(builder: Builder, segment: ShellSegment): boolean {
  const { tokens, precededBy, endedBy } = segment;
  // A separator right after a `)` ends the command that holds it.
  if (precededBy !== ")" && precededBy !== "(") flush(builder);
  builder.words.push(...tokens);
  if (tokens.length > 0) builder.justOpened = false;
  if (endedBy === "(") return open(builder);
  builder.justOpened = false;
  if (endedBy === ")") return close(builder);
  flush(builder);
  return true;
}

/** The commands of one text, or undefined for a form that is not modelled. */
function linesOf(
  segments: readonly ShellSegment[],
): ShellToken[][] | undefined {
  const builder: Builder = {
    lines: [],
    words: [],
    frames: [],
    justOpened: false,
  };
  if (!segments.every((segment) => add(builder, segment))) return undefined;
  flush(builder);
  return builder.frames.length === 0 ? builder.lines : undefined;
}

/** Every simple command of `parsed` with its words, those in substitutions
 *  and subshells as commands of their own. Undefined for a form that is not
 *  modelled. */
export function commandLines(
  parsed: ParsedCommand,
): ShellToken[][] | undefined {
  const texts = new Map<object | undefined, ShellSegment[]>();
  for (const segment of parsed.segments) {
    const body = substitutionBodyOf(segment);
    const text = texts.get(body);
    if (text === undefined) texts.set(body, [segment]);
    else text.push(segment);
  }
  const lines: ShellToken[][] = [];
  for (const text of texts.values()) {
    const read = linesOf(text);
    if (read === undefined) return undefined;
    lines.push(...read);
  }
  return lines;
}
