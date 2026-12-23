// What an ssh of a command may get on its stdin: whether the far side runs it, and the files that redirections name.

import {
  allowOneRead,
  type RemoteReads,
} from "../../analysis/ssh/ssh-remote-reads.ts";
import { sshStdinUse } from "../../analysis/ssh/ssh-remote-stdin.ts";
import {
  type SshStdinUse,
  stdinReach,
} from "../../analysis/ssh/ssh-stdin-reach.ts";
import { MANY_READINGS, type SshCall } from "./ssh-call.ts";
import { findSshIndex } from "./ssh-command-segments.ts";

const INTERPRETER_WITH_DASH =
  /\b(?:(?:python|pypy|node|ruby|perl)[\d.]*t?|bash|sh|zsh|dash|ksh|ash)\s+-$/;

export interface CallStdin {
  /** Something may supply the stdin, and the far side runs it. */
  executes: boolean;
  /** The files redirected into the call, as the command names them, each once.
   *  None when ssh does not use its stdin. */
  files: readonly string[];
}

export function callStdin(
  call: SshCall | undefined,
  remoteCommand: string,
  preceding: string | undefined,
  reads: RemoteReads,
): CallStdin {
  const { reaches, runs } = stdinUse(call, reads);
  const redirected = reaches === false ? [] : (call?.stdinFrom ?? []);
  const supplied =
    preceding === "|" || preceding === "|&" || redirected.length > 0;
  return {
    executes: supplied && (runs ?? INTERPRETER_WITH_DASH.test(remoteCommand)),
    files: [...new Set(redirected.flatMap(({ path }) => path ?? []))],
  };
}

/** With many readings, one that reaches ssh is enough, and no remote command
 *  is read. */
function stdinUse(call: SshCall | undefined, reads: RemoteReads): SshStdinUse {
  const readings = call?.readings ?? [];
  if (
    readings.length > MANY_READINGS &&
    readings.some((words) => stdinReach(words, findSshIndex(words)).use.reaches)
  )
    return { reaches: true, runs: true };
  allowOneRead(reads, readings[0] ?? []);
  const uses = readings.map((words) =>
    sshStdinUse(words, findSshIndex(words), reads),
  );
  const reaching = uses.filter(({ reaches }) => reaches);
  return (
    reaching.find(({ runs }) => runs) ??
    reaching[0] ??
    uses[0] ?? { reaches: undefined, runs: undefined }
  );
}
