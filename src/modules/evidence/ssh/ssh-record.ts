// One ssh segment's evidence record: the parsed invocation, hint signals and what a pipe gives its stdin.

import { commandSignals, stdinSignals } from "../files/evidence-signals.ts";
import type { SshInvocation } from "./ssh-command-segments.ts";
import type { StdinEvidence } from "./ssh-stdin-source.ts";

export interface SshStdin {
  /** What a pipe gives it. The redirections are listed after the records. */
  piped: StdinEvidence | undefined;
  /** A pipe, a file or text in the command supplies it. */
  supplied: boolean;
  /** Whether the far side runs it as code, when that is known. */
  runs: boolean | undefined;
}

export function sshRecord(
  parsed: SshInvocation,
  stdin: SshStdin,
  remoteCommandSha256: string | undefined,
): Record<string, unknown> {
  const { piped } = stdin;
  const analyzedStdin =
    piped?.path === undefined ? undefined : stdinSignals(piped);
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
    ...(piped === undefined ? {} : { stdin: piped }),
  };
}
