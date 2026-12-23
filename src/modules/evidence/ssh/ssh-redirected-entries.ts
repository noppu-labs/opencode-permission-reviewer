// How the evidence lists what is redirected into the ssh calls: marks in the records, a note, and one entry for each source.

import type { ScriptHints } from "../files/evidence-signals.ts";
import { recordOf, type SshCallEvidence } from "./ssh-call-evidence.ts";
import type { StdinEvidence } from "./ssh-stdin-source.ts";

export type RedirectedEntry = StdinEvidence & {
  kind: "ssh-redirected-stdin";
  call: number;
  stdinSignals?: ScriptHints & { outboundUrls?: string[] };
};

/** Stands between the records and the redirected sources. The redaction of a
 *  private key looks for key text in the 256 characters after a header, and a
 *  path can look like key text, so the note is longer than that. */
export const REDIRECTED_NOTE = {
  kind: "note",
  text: "The entries below are the inputs that the command redirects into the ssh calls above. The number in call is the one in the record of that ssh, where stdin holds only what a pipe gives it. Which of them ssh gets depends on the shell: bash and sh use the last redirection, and zsh sends the pipe and then every redirection.",
} as const;

/** The note for `calls`. Text is not listed, so the note says where that is the
 *  redirection that bash uses. */
export function noteFor(calls: readonly SshCallEvidence[]): {
  kind: "note";
  text: string;
} {
  const endInText = calls.filter(
    ({ isCommand, stdinFrom }) =>
      isCommand &&
      stdinFrom.at(-1)?.kind === "text" &&
      stdinFrom.some(({ kind }) => kind !== "text"),
  );
  if (endInText.length === 0) return REDIRECTED_NOTE;
  const numbers = endInText.map(({ number }) => number).join(", ");
  return {
    kind: "note",
    text: `${REDIRECTED_NOTE.text} The last redirection of call ${numbers} is text in the command, which is not listed.`,
  };
}

/** The record of a call, with its number and the number of its redirections
 *  other than text, when it has any. */
export function markedRecordOf(call: SshCallEvidence): Record<string, unknown> {
  const redirections = call.stdinFrom.filter(
    ({ kind }) => kind !== "text",
  ).length;
  return {
    ...recordOf(call),
    ...(redirections === 0 ? {} : { call: call.number, redirections }),
  };
}
