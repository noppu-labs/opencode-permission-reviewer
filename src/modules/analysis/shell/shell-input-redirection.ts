// What a command's own redirections put on its stdin: a file, a heredoc or here-string, nothing, or something they do not name.

import type { ShellRedirection } from "./shell-redirections.ts";
import type { ShellSegment, ShellToken } from "./shell-token.ts";

export type StdinRedirection =
  /** A file, as the command names it. */
  | { kind: "file"; path: string }
  /** A heredoc or here-string. */
  | { kind: "text" }
  /** `/dev/null` or a closed descriptor. */
  | { kind: "nothing" }
  /** A process substitution or a copied descriptor. */
  | { kind: "unnamed" };

const STDIN_OPERATOR = /^0*</;
const FILE_OPERATOR = /^0*<>?$/;
/** An unquoted `<` on descriptor 0 with no target, at the end of a word. */
const OPEN_INPUT = /(?:^|[^\d<>&\\])0*<$/;

/** The last redirection of descriptor 0 decides. `undefined` when `segment`
 *  has none, and so keeps the stdin it was given. */
export function stdinRedirection(
  segment: ShellSegment,
  redirections: readonly ShellRedirection[],
): StdinRedirection | undefined {
  // In `< <(cmd)` the second `<` belongs to the substitution.
  if (opensInputSubstitution(segment) && isOpenInput(segment.tokens.at(-2)))
    return { kind: "unnamed" };
  const last = redirections.filter(replacesStdin).at(-1);
  if (last === undefined) return;
  const { operator, target } = last;
  if (operator.endsWith("<&"))
    return { kind: target === "-" ? "nothing" : "unnamed" };
  if (!FILE_OPERATOR.test(operator)) return { kind: "text" };
  return target === "/dev/null"
    ? { kind: "nothing" }
    : { kind: "file", path: target };
}

/** Whether the lexer ended the segment at the `(` of a `<(cmd)`. */
export function opensInputSubstitution({
  tokens,
  endedBy,
}: ShellSegment): boolean {
  return endedBy === "(" && isOpenInput(tokens.at(-1));
}

function isOpenInput(token: ShellToken | undefined): boolean {
  return token !== undefined && OPEN_INPUT.test(token.raw);
}

/** `<&0` copies stdin onto itself. */
function replacesStdin({ operator, target }: ShellRedirection): boolean {
  if (!STDIN_OPERATOR.test(operator)) return false;
  return !(operator.endsWith("<&") && target === "0");
}
