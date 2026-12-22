// What the evidence gathers for each ssh of a command: the parsed call and the sources of its stdin.

import { elementAt } from "../../../utils/element-at.ts";
import { evidenceJson } from "../../../utils/evidence-json.ts";
import { sentLines } from "../../analysis/ssh/ssh-heredoc-lines.ts";
import { sshStdinUse } from "../../analysis/ssh/ssh-remote-stdin.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import { type FileEvidence, sha256 } from "../files/file-evidence.ts";
import type { EvidenceScope } from "../providers/provider.ts";
import { type SshCall, sshCall } from "./ssh-call.ts";
import { findSshIndex, type SshInvocation } from "./ssh-command-segments.ts";
import { type SshStdin, sshRecord } from "./ssh-record.ts";
import { redirectedEvidence } from "./ssh-redirected-stdin.ts";
import { isPiped, pipeEvidence } from "./ssh-stdin-source.ts";

export interface SshCallEvidence {
  segment: ShellCommandSegmentWithDirectory;
  parsed: SshInvocation;
  /** The call, when redirections of its own may supply its stdin. */
  redirected?: SshCall;
  stdin: SshStdin;
}

/** The evidence of the ssh in `segments[index]`, with only its pipe among the
 *  sources of its stdin. */
export function callEvidence(
  segments: readonly ShellCommandSegmentWithDirectory[],
  index: number,
  parsed: SshInvocation,
  piped: FileEvidence | undefined,
): SshCallEvidence {
  const segment = elementAt(segments, index, "segments");
  const call = sshCall(segments, index);
  const { reaches, runs } = sshStdinUse(call.tokens, findSshIndex(call.tokens));
  const redirected = reaches && call.stdinFrom.length > 0;
  return {
    segment,
    parsed,
    ...(redirected ? { redirected: call } : {}),
    stdin: {
      sources: pipeEvidence(segment, piped),
      supplied: isPiped(segment) || redirected,
      runs,
    },
  };
}

/** Adds the redirected sources to `calls`. They share the room that the
 *  records leave without them, so no piped file is cut for them. */
export async function addRedirected(
  calls: SshCallEvidence[],
  command: string,
  scope: EvidenceScope,
): Promise<void> {
  if (!calls.some(({ redirected }) => redirected !== undefined)) return;
  const isSent = sentLines(command);
  const room = {
    left: scope.maxChars - evidenceJson(calls.map(recordOf)).length,
  };
  for (const { segment, redirected, stdin } of calls) {
    if (redirected === undefined) continue;
    // biome-ignore lint/performance/noAwaitInLoops: each call reads within the room the ones before it left
    const sources = await redirectedEvidence(
      redirected,
      segment,
      scope,
      room,
      isSent(segment),
    );
    stdin.sources = [...stdin.sources, ...sources];
  }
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
