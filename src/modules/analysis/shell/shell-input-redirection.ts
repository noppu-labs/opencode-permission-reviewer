// The redirection that supplies a command's stdin: a file, a heredoc or a here-string.

import type { ShellRedirection } from "./shell-redirections.ts";

const STDIN_OPERATOR = /^0*</;
const FILE_OPERATOR = /^0*<>?$/;

/** The last redirection on descriptor 0, which decides what stdin is.
 *  `undefined` when there is none, when it copies another descriptor and when
 *  it is `/dev/null`, which supplies nothing. */
function inputRedirection(
  redirections: readonly ShellRedirection[],
): ShellRedirection | undefined {
  const last = redirections
    .filter(({ operator }) => STDIN_OPERATOR.test(operator))
    .at(-1);
  if (last === undefined || last.operator.endsWith("<&")) return;
  return last.target === "/dev/null" ? undefined : last;
}

/** What a segment's own redirections say about its stdin. A segment without
 *  such a redirection has neither key. */
export interface RedirectedStdin {
  /** A file, a heredoc or a here-string supplies it. */
  stdinRedirected?: true;
  /** The file, as the command names it. */
  inputFile?: string;
}

export function redirectedStdin(
  redirections: readonly ShellRedirection[],
): RedirectedStdin {
  const input = inputRedirection(redirections);
  if (input === undefined) return {};
  return FILE_OPERATOR.test(input.operator)
    ? { stdinRedirected: true, inputFile: input.target }
    : { stdinRedirected: true };
}

/** Only those keys of `segment`, for a copy that leaves its others out. */
export function pickRedirectedStdin(segment: RedirectedStdin): RedirectedStdin {
  const { stdinRedirected, inputFile } = segment;
  return {
    ...(stdinRedirected === undefined ? {} : { stdinRedirected }),
    ...(inputFile === undefined ? {} : { inputFile }),
  };
}
