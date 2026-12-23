// What a command's own redirections may put on its stdin: files, the text of a heredoc or here-string, or something they do not name.

import { redirectionsIn } from "./shell-redirection-operators.ts";
import type { ShellRedirection } from "./shell-redirections.ts";
import {
  type ShellSegment,
  type ShellToken,
  sliceToken,
} from "./shell-token.ts";

export interface StdinRedirection {
  /** The file, as the command names it, with the `(` where the lexer ended the
   *  word at one. Unset for a heredoc, a here-string, a process substitution
   *  and a copied descriptor. */
  path?: string;
}

const STDIN_OPERATOR = /^0*</;
const FILE_OPERATOR = /^0*<>?$/;
/** An unquoted `<` on descriptor 0 with no target, at the end of a word. */
const OPEN_INPUT = /(?:^|[^\d<>&\\])0*<$/;
const STDIN_PATH = /^\/(?:dev\/(?:stdin|fd\/0)|proc\/self\/fd\/0)$/;

/** Every source the redirections of `segment` may give its stdin, in order.
 *  bash and sh use the last one; zsh joins the pipe and all of them. */
export function stdinRedirections(
  segment: ShellSegment,
  redirections: readonly ShellRedirection[],
): StdinRedirection[] {
  const sources = redirections.flatMap(sourceOf);
  const last = sources.at(-1);
  if (
    segment.endedBy === "(" &&
    last?.path &&
    segment.tokens.at(-1)?.value.endsWith(last.path)
  )
    last.path += "(";
  // In `< <(cmd)` the second `<` belongs to the substitution.
  if (opensInputSubstitution(segment) && isOpenInput(segment.tokens.at(-2)))
    sources.push({});
  return sources;
}

/** The tokens with a redirection that ends a word as a token of its own:
 *  `normalizeShellRedirections` takes all of the word after `>` for its target,
 *  in `> log<file` too. */
export function separateRedirections(
  tokens: readonly ShellToken[],
): ShellToken[] {
  return tokens.flatMap((token) => {
    const at = redirectionsIn(token)[0]?.index ?? 0;
    // Digits before the operator are its descriptor. An empty quote at the end
    // is a target that a slice would lose.
    const whole =
      at === 0 ||
      /^\d+$/.test(token.value.slice(0, at)) ||
      token.spans?.at(-1)?.text === "";
    return whole ? [token] : [sliceToken(token, 0, at), sliceToken(token, at)];
  });
}

/** Whether the lexer ended the segment at the `(` of a `<(cmd)`. */
export function opensInputSubstitution({
  tokens,
  endedBy,
}: ShellSegment): boolean {
  return endedBy === "(" && isOpenInput(tokens.at(-1));
}

export function isStdinPath(path: string): boolean {
  return STDIN_PATH.test(path);
}

/** Whether a redirection leaves stdin as it is: `<&0` or `< /dev/stdin`. */
export function keepsOwnStdin({ operator, target }: ShellRedirection): boolean {
  if (!STDIN_OPERATOR.test(operator)) return false;
  return operator.endsWith("<&")
    ? target === "0"
    : FILE_OPERATOR.test(operator) && isStdinPath(target);
}

function isOpenInput(token: ShellToken | undefined): boolean {
  return token !== undefined && OPEN_INPUT.test(token.raw);
}

/** `/dev/null` and a closed descriptor supply nothing. */
function sourceOf(redirection: ShellRedirection): StdinRedirection[] {
  const { operator, target } = redirection;
  if (!STDIN_OPERATOR.test(operator) || keepsOwnStdin(redirection)) return [];
  if (operator.endsWith("<&")) return target === "-" ? [] : [{}];
  if (!FILE_OPERATOR.test(operator)) return [{}];
  return target === "/dev/null" ? [] : [{ path: target }];
}
