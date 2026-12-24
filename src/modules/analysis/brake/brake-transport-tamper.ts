// Whether a request's commands could write transport config through a path the
// brake cannot read.

import type { Redirection } from "../capability/models/capability-types.ts";
import { type ShellToken, tokenCharIsQuoted } from "../shell/shell-token.ts";
import type { AnalyzedSegment } from "./brake-analyzed-segments.ts";
import { commandName, splitArguments } from "./brake-arguments.ts";
import { unclearDotOrBrace } from "./brake-dot-or-brace.ts";
import { dotOrBrace } from "./brake-request-scan.ts";

const GLOBS = new Set(["*", "?", "["]);
const DYNAMIC = /[$`*?[]/;

/** Commands whose operands may be written: every one of their operands
 *  counts as a destination. */
const WRITERS = new Set([
  "cp",
  "mv",
  "ln",
  "install",
  "tee",
  "dd",
  "rsync",
  "touch",
  "truncate",
  "sed",
  "perl",
]);

function hasUnquotedGlob(token: ShellToken): boolean {
  for (let index = 0; index < token.value.length; index += 1)
    if (GLOBS.has(token.value[index] ?? "") && !tokenCharIsQuoted(token, index))
      return true;
  return false;
}

function writesDynamicTarget(redirection: Redirection): boolean {
  return redirection.operator.includes(">") && DYNAMIC.test(redirection.target);
}

function writesDynamicOperand(command: readonly ShellToken[]): boolean {
  const name = commandName(command);
  if (name === undefined || !WRITERS.has(name)) return false;
  return splitArguments(command).operands.some((operand) =>
    DYNAMIC.test(operand.value),
  );
}

/** Whether any segment has a word with an unquoted `*`, `?` or `[`, an
 *  output redirection whose target holds `$`, a backtick or a glob
 *  character, or a writing command with such an operand; or whether `text`,
 *  the whole request, holds a lone `.` or a brace the words leave unclear. */
export function segmentsTamperTransport(
  analyzed: AnalyzedSegment[],
  text: string,
): boolean {
  if (dotOrBrace(text) && unclearDotOrBrace(analyzed, text)) return true;
  return analyzed.some(
    ({ segment, effective, redirections, segmentRedirections }) =>
      segment.tokens.some(hasUnquotedGlob) ||
      effective.some(
        (command) =>
          command.some(hasUnquotedGlob) || writesDynamicOperand(command),
      ) ||
      segmentRedirections.some(writesDynamicTarget) ||
      redirections.some((list) => list.some(writesDynamicTarget)),
  );
}
