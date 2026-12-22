// Keeps each substitution in one word: double quotes around the unquoted `$(…)` of a command, before the lexer would end the command there, and the words of a backtick substitution, which it splits, joined again.

import { substitutionBodyEnd } from "../shell/shell-substitution-end.ts";

/** Text that is copied as it is: an escape, a quoted string, a backtick
 *  substitution, and a comment. */
const LITERAL =
  /\\[\s\S]|\$'(?:\\[\s\S]|[^'\\])*'|'[^']*'|`(?:\\[\s\S]|[^`\\])*`|(?<![^\s;|&()])#[^\n]*/y;
/** The same inside double quotes, where only a backslash and a backtick
 *  differ from plain text. */
const QUOTED_LITERAL = /\\[\s\S]|`(?:\\[\s\S]|[^`\\])*`/y;

/** `command` with each unquoted `$(…)` in double quotes. Nothing changes from
 *  a substitution that is not closed. */
export function quoteSubstitutions(command: string): string {
  let text = "";
  let inDouble = false;
  let index = 0;
  while (index < command.length) {
    if (command.startsWith("$(", index)) {
      const end = substitutionBodyEnd(command, index + 2, "command") + 1;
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

function literalAt(command: string, index: number, inDouble: boolean): string {
  const literal = inDouble ? QUOTED_LITERAL : LITERAL;
  literal.lastIndex = index;
  return literal.exec(command)?.[0] ?? command.charAt(index);
}

/** `words` with each backtick substitution in one word. One that is not
 *  closed changes nothing. */
export function joinBackticks(words: readonly string[]): readonly string[] {
  const joined: string[] = [];
  let open: string[] = [];
  for (const word of words) {
    const isEdge = word.split("`").length % 2 === 0;
    if (open.length === 0 && !isEdge) joined.push(word);
    else open.push(word);
    if (isEdge && open.length > 1) {
      joined.push(open.join(" "));
      open = [];
    }
  }
  return [...joined, ...open];
}
