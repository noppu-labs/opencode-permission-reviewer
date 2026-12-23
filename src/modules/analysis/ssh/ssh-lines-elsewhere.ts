// Whether some line of a command may run on another machine, in a container or not at all, although the lexer reads it as a command of this shell.

import type { ProbeCache } from "../shell/shell-lex-state.ts";
import { literalAt, substitutionEnd } from "./quoted-substitutions.ts";

/** A heredoc, or the mark that the analysis leaves in place of one. */
const HEREDOC = /(?<!<)<<(?!<)|<HEREDOC:/;
/** What may define a function or an alias, or pass one on. */
const DEFINITION =
  /alias|function|declare|typeset|\b(?:eval|source)\b|\(\s*\)|(?:^|[\s;&|({])\.[ \t]+(?:<\(|[^-\s;&|<>)])/;
/** A `${…}` with more than plain text in it, and `$[`. */
const EXPANSION = /\$\[|\$\{[^}]*(?:[;&|<>()\n"'`{\\]|\s#)/;
const SUBSTITUTION = /^(?:\$\(|`)/;
/** One that the lexer reads as the shell does: it has no double quote, or
 *  nothing beside them that could end a word early. */
const PLAIN_SUBSTITUTION =
  /^(?:\$\((?:[^"#]*|[\w ./:=+%@,~*?${}"-]*)\)|`(?:(?:\\[^"#]|[^"#`\\])*|[\w ./:=+%@,~*?${}"-]*)`)$/;

/** One answer for the whole command. It is wide on purpose: a command that is
 *  `true` here without need only has its redirected files listed by name. */
export function mayRunElsewhere(command: string): boolean {
  const joined = command.replaceAll("\\\n", "");
  return (
    HEREDOC.test(joined) ||
    DEFINITION.test(joined.replace(/["'\\]/g, "")) ||
    EXPANSION.test(joined) ||
    splitsSubstitution(command) ||
    splitsSubstitution(joined)
  );
}

/** Whether a `$(…)` in double quotes, or a backtick substitution, is not plain.
 *  The lexer ends the outer quotes at a quote inside it. */
function splitsSubstitution(command: string): boolean {
  let inDouble = false;
  let index = 0;
  const probes: ProbeCache = {};
  while (index < command.length) {
    const text =
      inDouble && command.startsWith("$(", index)
        ? command.slice(index, substitutionEnd(command, index, probes))
        : literalAt(command, index, inDouble);
    if (SUBSTITUTION.test(text) && !PLAIN_SUBSTITUTION.test(text)) return true;
    if (text === '"') inDouble = !inDouble;
    index += text.length;
  }
  return false;
}
