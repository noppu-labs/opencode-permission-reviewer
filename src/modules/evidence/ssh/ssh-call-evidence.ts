// What the evidence gathers for one ssh of a command: the parsed call and the sources of its stdin.

import {
  type SshStdinUse,
  sshStdinUse,
} from "../../analysis/ssh/ssh-remote-stdin.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import { type FileEvidence, sha256 } from "../files/file-evidence.ts";
import { MANY_READINGS, type SshCall } from "./ssh-call.ts";
import { findSshIndex, type SshInvocation } from "./ssh-command-segments.ts";
import { type SshStdin, sshRecord } from "./ssh-record.ts";
import type { RedirectedEntry } from "./ssh-redirected-entries.ts";
import { isPiped, pipeEvidence } from "./ssh-stdin-source.ts";

export interface SshCallEvidence {
  /** The place of its record in the evidence, from 1. */
  number: number;
  segment: ShellCommandSegmentWithDirectory;
  parsed: SshInvocation;
  stdin: SshStdin;
  /** The redirections that may supply its stdin, still to be read. */
  stdinFrom: SshCall["stdinFrom"];
  line: SshCall["line"];
  /** ssh is known to be the command and to get its stdin. Otherwise the
   *  redirections are not read. */
  isCommand: boolean;
  /** The entries shown for `stdinFrom`, added by `addRedirected`. */
  redirected: RedirectedEntry[];
  /** On the first call that has redirections the evidence leaves out: how
   *  many it leaves out of this call and the ones after it. */
  notShown?: number;
}

/** The evidence of the ssh in `segment`, before its redirections are read. */
export function callEvidence(
  number: number,
  segment: ShellCommandSegmentWithDirectory,
  parsed: SshInvocation,
  piped: FileEvidence | undefined,
  call: SshCall | undefined,
): SshCallEvidence {
  const { reaches, runs } = stdinUse(call);
  const stdinFrom = reaches === false ? [] : (call?.stdinFrom ?? []);
  return {
    number,
    segment,
    parsed,
    stdin: {
      piped: pipeEvidence(segment, piped),
      supplied: isPiped(segment) || stdinFrom.length > 0,
      runs,
    },
    stdinFrom,
    line: call?.line ?? (() => [segment]),
    isCommand: reaches === true,
    redirected: [],
  };
}

function stdinUse(call: SshCall | undefined): SshStdinUse {
  const uses = (call?.readings ?? []).map((words) =>
    sshStdinUse(words, findSshIndex(words)),
  );
  const reaching = uses.filter(({ reaches }) => reaches);
  if (reaching.length > 0 && uses.length > MANY_READINGS)
    return { reaches: true, runs: true };
  return (
    reaching.find(({ runs }) => runs) ??
    reaching[0] ??
    uses[0] ?? { reaches: undefined, runs: undefined }
  );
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
