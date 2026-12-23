// Puts double quotes around the unquoted `$(…)` of a command, so that the lexer keeps each in its word instead of ending the command there.

import type { ProbeCache } from "../shell/shell-lex-state.ts";
import { substitutionBodyEnd } from "../shell/shell-substitution-end.ts";

/** Text that is copied as it is: an escape, a single-quoted or `$'...'` string,
 *  a backtick substitution (to the end when it is not closed), and a comment. */
const LITERAL =
  /\\[\s\S]|\$'(?:\\[\s\S]|[^'\\])*'|'[^']*'|`(?:\\[\s\S]?|[^`\\])*(?:`|$)|(?<![^\s;|&()])#[^\n]*/y;
/** The same inside double quotes, where only a backslash and a backtick
 *  differ from plain text. */
const QUOTED_LITERAL = /\\[\s\S]|`(?:\\[\s\S]?|[^`\\])*(?:`|$)/y;

/** Nothing changes from a substitution that is not closed. */
export function quoteSubstitutions(command: string): string {
  let text = "";
  let inDouble = false;
  let index = 0;
  const probes: ProbeCache = {};
  while (index < command.length) {
    if (command.startsWith("$(", index)) {
      const end = substitutionEnd(command, index, probes);
      if (end > command.length) break;
      const body = command.slice(index, end);
      text += inDouble ? body : `"${body}"`;
      index = end;
      continue;
    }
    const copied = literalAt(command, index, inDouble);
    if (copied === '"') inDouble = !inDouble;
    text += copied;
    index += copied.length;
  }
  return text + command.slice(index);
}

/** The index after the `$(…)` at `index`, past the end when it is not closed.
 *  The calls for one text share `probes`: what it holds covers all of it. */
export function substitutionEnd(
  text: string,
  index: number,
  probes: ProbeCache,
): number {
  const start = index + 2;
  return (
    substitutionBodyEnd(
      text,
      start,
      "command",
      undefined,
      undefined,
      undefined,
      probes,
    ) + 1
  );
}

export function literalAt(
  command: string,
  index: number,
  inDouble: boolean,
): string {
  const literal = inDouble ? QUOTED_LITERAL : LITERAL;
  literal.lastIndex = index;
  return literal.exec(command)?.[0] ?? command.charAt(index);
}
