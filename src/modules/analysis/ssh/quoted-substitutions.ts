// Rewrites the `$(…)` of a command so that the lexer reads the text around them as the shell does: an unquoted one gets quotes, to stay in its word, and a quoted one can be emptied.

import { substitutionBodyEnd } from "../shell/shell-substitution-end.ts";

/** Text that is copied as it is: an escape, a single-quoted or `$'...'` string,
 *  a backtick substitution, and a comment. */
const LITERAL =
  /\\[\s\S]|\$'(?:\\[\s\S]|[^'\\])*'|'[^']*'|`(?:\\[\s\S]|[^`\\])*`|(?<![^\s;|&()])#[^\n]*/y;
/** The same inside double quotes, where only a backslash and a backtick
 *  differ from plain text. */
const QUOTED_LITERAL = /\\[\s\S]|`(?:\\[\s\S]|[^`\\])*`/y;

/** Nothing changes from a substitution that is not closed. */
export function quoteSubstitutions(command: string): string {
  const { text, rest } = rewritten(command, (body, inDouble) =>
    inDouble ? body : `"${body}"`,
  );
  return text + rest;
}

/** `command` with each `$(…)` in double quotes emptied. The lexer ends the
 *  outer quotes at a quote inside one, and then takes its text for commands. */
export function emptyQuotedSubstitutions(command: string): string {
  return rewritten(command, (body, inDouble) => (inDouble ? "$()" : body)).text;
}

/** `rest` starts at a substitution that is not closed. */
function rewritten(
  command: string,
  rewrite: (body: string, inDouble: boolean) => string,
): { text: string; rest: string } {
  let text = "";
  let inDouble = false;
  let index = 0;
  while (index < command.length) {
    if (command.startsWith("$(", index)) {
      const end = substitutionBodyEnd(command, index + 2, "command") + 1;
      if (end > command.length) break;
      text += rewrite(command.slice(index, end), inDouble);
      index = end;
      continue;
    }
    const copied = literalAt(command, index, inDouble);
    if (copied === '"') inDouble = !inDouble;
    text += copied;
    index += copied.length;
  }
  return { text, rest: command.slice(index) };
}

function literalAt(command: string, index: number, inDouble: boolean): string {
  const literal = inDouble ? QUOTED_LITERAL : LITERAL;
  literal.lastIndex = index;
  return literal.exec(command)?.[0] ?? command.charAt(index);
}
