// One ssh segment's evidence record: the parsed invocation, hint signals and its stdin.

import { commandSignals, stdinSignals } from "../files/evidence-signals.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import type { SshInvocation } from "./ssh-command-segments.ts";

/** How ssh's stdin is supplied, and what becomes of it. */
export interface SshStdin {
  /** The one file it comes from, when there is one. */
  file: FileEvidence | undefined;
  piped: boolean;
  /** A file, a pipe or a redirection supplies it. */
  supplied: boolean;
  /** The far side runs it as code. */
  runs: boolean;
}

export function sshRecord(
  parsed: SshInvocation,
  stdin: SshStdin,
  remoteCommandSha256: string | undefined,
): Record<string, unknown> {
  const analyzedStdin = stdinSignals(stdin.file);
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
    ...stdinField(stdin),
  };
}

function stdinField({ file, piped }: SshStdin): Record<string, unknown> {
  if (file !== undefined) return { stdin: file };
  return piped
    ? {
        stdin: {
          status: "unresolved",
          reason: "pipeline producer is not one regular cat file",
        },
      }
    : {};
}
