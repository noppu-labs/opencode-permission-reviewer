// One ssh segment's evidence record: the parsed invocation, hint signals and its stdin.

import { commandSignals, stdinSignals } from "../files/evidence-signals.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import type { SshInvocation } from "./ssh-command-segments.ts";

export function sshRecord(
  parsed: SshInvocation,
  preceding: string | undefined,
  stdin: FileEvidence | undefined,
  remoteCommandSha256: string | undefined,
  executesStdin: boolean,
): Record<string, unknown> {
  const analyzedStdin = stdinSignals(stdin);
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
    signals: commandSignals(parsed.remoteCommand, executesStdin),
    ...(analyzedStdin === undefined ? {} : { stdinSignals: analyzedStdin }),
    ...stdinField(stdin, preceding),
  };
}

function stdinField(
  stdin: FileEvidence | undefined,
  preceding: string | undefined,
): Record<string, unknown> {
  if (stdin !== undefined) return { stdin };
  return preceding === "|" || preceding === "|&"
    ? {
        stdin: {
          status: "unresolved",
          reason: "pipeline producer is not one regular cat file",
        },
      }
    : {};
}
