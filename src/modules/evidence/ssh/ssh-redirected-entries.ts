// How the evidence lists what is redirected into the ssh calls: marks in the records, a note, and one entry for each source.

import { stdinSignals } from "../files/evidence-signals.ts";
import { recordOf, type SshCallEvidence } from "./ssh-call-evidence.ts";
import type { StdinEvidence } from "./ssh-stdin-source.ts";

/** Stands between the records and the redirected sources. The redaction of a
 *  private key looks for key text in the 256 characters after a header, and a
 *  path can look like key text, so the note is longer than that. */
export const REDIRECTED_NOTE = {
  kind: "note",
  text: "The entries below are the inputs that the command redirects into the ssh calls above. The number in call is the one in the record of that ssh, where stdin holds only what a pipe gives it. Which of them ssh gets depends on the shell: bash and sh use the last redirection, and zsh sends the pipe and then every redirection.",
} as const;

/** The record of a call, with its number and that of its redirections when it
 *  has any. */
export function markedRecordOf(call: SshCallEvidence): Record<string, unknown> {
  const redirections = call.stdinFrom.filter(
    ({ kind }) => kind !== "text",
  ).length;
  return {
    ...recordOf(call),
    ...(redirections === 0 ? {} : { call: call.number, redirections }),
  };
}

/** The entries for what `addRedirected` gave a call. */
export function redirectedEntries({
  number,
  redirected,
}: SshCallEvidence): Record<string, unknown>[] {
  return redirected.map((evidence) => entryOf(number, evidence));
}

export function entryOf(
  call: number,
  evidence: StdinEvidence,
): Record<string, unknown> {
  const signals =
    evidence.path === undefined ? undefined : stdinSignals(evidence);
  return {
    kind: "ssh-redirected-stdin",
    call,
    ...(signals === undefined ? {} : { stdinSignals: signals }),
    ...evidence,
  };
}
