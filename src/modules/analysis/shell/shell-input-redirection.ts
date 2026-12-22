// The redirection that supplies a command's stdin: a file, a heredoc or a here-string.

import type { ShellRedirection } from "./shell-redirections.ts";

const STDIN_OPERATOR = /^0*</;

/** The last redirection on descriptor 0, which decides what stdin is.
 *  `undefined` when there is none, when it copies another descriptor and when
 *  it is `/dev/null`, which supplies nothing. */
export function inputRedirection(
  redirections: readonly ShellRedirection[],
): ShellRedirection | undefined {
  const last = redirections
    .filter(({ operator }) => STDIN_OPERATOR.test(operator))
    .at(-1);
  if (last === undefined || last.operator.endsWith("<&")) return;
  return last.target === "/dev/null" ? undefined : last;
}
