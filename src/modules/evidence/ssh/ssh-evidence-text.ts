// The text of the ssh evidence: the records, then what is redirected into the calls.

import { evidenceJson } from "../../../utils/evidence-json.ts";
import { recordOf, type SshCallEvidence } from "./ssh-call-evidence.ts";
import { involvesPrivateKey, mayHoldPrivateKey } from "./ssh-private-key.ts";
import {
  markedRecordOf,
  REDIRECTED_NOTE,
  redirectedEntries,
} from "./ssh-redirected-entries.ts";
import { addRedirected, distinctSources } from "./ssh-redirected-stdin.ts";
import type { StdinFileReader } from "./ssh-stdin-files.ts";

/** Reads the redirected files into `calls` and gives the text of all: the
 *  records, a note and the redirected sources, and after them the number
 *  of redirections left out. The records stay whole: the rest gets only the
 *  room that they leave. */
export async function readRedirectedAndRender(
  calls: SshCallEvidence[],
  command: string,
  readFile: StdinFileReader,
  maxChars: number,
): Promise<string> {
  const records = calls.map(recordOf);
  const base = evidenceJson(records);
  const sources = calls.flatMap(distinctSources);
  if (sources.length === 0) return bounded(base, maxChars);
  const marked = [...calls.map(markedRecordOf), REDIRECTED_NOTE];
  // Saves a second serialization when there is no room: `base` gives the same.
  const head = base.length < maxChars ? evidenceJson(marked) : base;
  // The redaction of a key that a record holds in part runs to the end of the
  // text. It takes the note then, and would take what follows.
  const room = head.includes(REDIRECTED_NOTE.text) ? maxChars - head.length : 0;
  const notShown = await addRedirected(sources, command, readFile, {
    room,
    holdBack:
      room > 0 &&
      (involvesPrivateKey(command, records) ||
        calls.some(({ stdin }) => mayHoldPrivateKey(stdin.piped))),
  });
  const entries = calls.flatMap(redirectedEntries);
  const text = bounded(
    entries.length === 0 ? base : evidenceJson([...marked, ...entries]),
    maxChars,
  );
  return notShown === 0
    ? text
    : `${text}\n<ssh_redirections_not_shown count="${notShown}" />`;
}

function bounded(serialized: string, maxChars: number): string {
  return serialized.length <= maxChars
    ? serialized
    : `${serialized.slice(0, maxChars)}\n<ssh_enrichment_truncated characters="${serialized.length - maxChars}" />`;
}
