// One ssh segment's evidence record: the parsed invocation, hint signals and its stdin.

import { commandSignals, stdinSignals } from "../files/evidence-signals.ts";
import type { SshInvocation } from "./ssh-command-segments.ts";
import type { SshStdin } from "./ssh-stdin-source.ts";

/** `pipesFile`: a `cat` pipes one file into ssh. The dash pattern counts that
 *  even where a redirection replaces the pipe. */
export function sshRecord(
  parsed: SshInvocation,
  stdin: SshStdin,
  pipesFile: boolean,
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
    signals: commandSignals(
      parsed.remoteCommand,
      stdin.supplied || pipesFile,
      stdin.runs,
    ),
    ...(analyzedStdin === undefined ? {} : { stdinSignals: analyzedStdin }),
    ...stdinField(stdin),
  };
}

function stdinField({ file, unresolved }: SshStdin): Record<string, unknown> {
  if (file !== undefined) return { stdin: file };
  return unresolved === undefined
    ? {}
    : { stdin: { status: "unresolved", reason: unresolved } };
}
