// What the evidence gathers for one ssh of a command: the parsed call and the sources of its stdin.

import { sshStdinUse } from "../../analysis/ssh/ssh-remote-stdin.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import { type FileEvidence, sha256 } from "../files/file-evidence.ts";
import type { SshCall } from "./ssh-call.ts";
import type { SshInvocation } from "./ssh-command-segments.ts";
import { type SshStdin, sshRecord } from "./ssh-record.ts";
import { isPiped, pipeEvidence } from "./ssh-stdin-source.ts";

export interface SshCallEvidence {
  segment: ShellCommandSegmentWithDirectory;
  parsed: SshInvocation;
  stdin: SshStdin;
  /** The redirections that may supply its stdin, still to be read. */
  stdinFrom: SshCall["stdinFrom"];
  /** `false` when ssh is not known to be the command they belong to. */
  isCommand: boolean;
  /** On the first call that has redirections the evidence leaves out: how
   *  many it leaves out of this call and the ones after it. */
  notShown?: number;
}

/** The evidence of the ssh in `segment`, with only its pipe among the sources
 *  of its stdin. */
export function callEvidence(
  segment: ShellCommandSegmentWithDirectory,
  parsed: SshInvocation,
  piped: FileEvidence | undefined,
  call: SshCall | undefined,
): SshCallEvidence {
  const { reaches, runs } = call
    ? sshStdinUse(call.tokens, call.sshIndex)
    : { reaches: undefined, runs: undefined };
  const stdinFrom = reaches === false ? [] : (call?.stdinFrom ?? []);
  return {
    segment,
    parsed,
    stdin: {
      sources: pipeEvidence(segment, piped),
      supplied: isPiped(segment) || stdinFrom.length > 0,
      runs,
    },
    stdinFrom,
    isCommand: reaches === true,
  };
}

export function recordOf({
  parsed,
  stdin,
}: SshCallEvidence): Record<string, unknown> {
  return sshRecord(parsed, stdin, remoteCommandDigest(parsed));
}

export function remoteCommandDigest(parsed: SshInvocation): string | undefined {
  return parsed.remoteCommand ? sha256(parsed.remoteCommand) : undefined;
}
