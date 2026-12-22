// One ssh segment's evidence record: the parsed invocation, hint signals and its stdin.

import { commandSignals, stdinSignals } from "../files/evidence-signals.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import type { SshInvocation } from "./ssh-command-segments.ts";
import type { StdinEvidence } from "./ssh-stdin-source.ts";

export interface SshStdin {
  /** Each source, the pipe first and then the redirections in order. Which of
   *  them ssh gets depends on the shell. */
  sources: readonly StdinEvidence[];
  /** A pipe, a file or text in the command supplies it. */
  supplied: boolean;
  /** Whether the far side runs it as code, when that is known. */
  runs: boolean | undefined;
}

/** The sources that name a file, read or not. */
export function stdinFiles(sources: readonly StdinEvidence[]): FileEvidence[] {
  return sources.filter((source) => source.path !== undefined);
}

export function sshRecord(
  parsed: SshInvocation,
  stdin: SshStdin,
  remoteCommandSha256: string | undefined,
): Record<string, unknown> {
  const analyzedStdin = stdinSignals(stdinFiles(stdin.sources));
  return {
    kind: "ssh",
    destination: parsed.destination,
    host: parsed.host,
    ...(parsed.user === undefined ? {} : { user: parsed.user }),
    ...(parsed.port === undefined ? {} : { port: parsed.port }),
    ...(parsed.identityFile === undefined
      ? {}
      : { identityFile: parsed.identityFile }),
    ...(parsed.strictHostKeyChecking === undefined
      ? {}
      : { strictHostKeyChecking: parsed.strictHostKeyChecking }),
    remoteCommand: parsed.remoteCommand || "<interactive or unspecified>",
    ...(remoteCommandSha256 === undefined ? {} : { remoteCommandSha256 }),
    signals: commandSignals(parsed.remoteCommand, stdin.supplied, stdin.runs),
    ...(analyzedStdin === undefined ? {} : { stdinSignals: analyzedStdin }),
    ...stdinFields(stdin.sources),
  };
}

function stdinFields([stdin, ...otherStdin]: readonly StdinEvidence[]): Record<
  string,
  unknown
> {
  return {
    ...(stdin === undefined ? {} : { stdin }),
    ...(otherStdin.length === 0 ? {} : { otherStdin }),
  };
}
