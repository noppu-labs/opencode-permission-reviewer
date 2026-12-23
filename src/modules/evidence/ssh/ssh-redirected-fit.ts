// The entry of one redirected source, with its content cut to the room that is left.

import { evidenceJson } from "../../../utils/evidence-json.ts";
import { withoutOpenEnd } from "../files/evidence-content.ts";
import {
  headWithin,
  omittedOnly,
  shortenedMetadata,
} from "../files/shortened-content.ts";
import { entryOf, type RedirectedEntry } from "./ssh-redirected-entries.ts";
import type { StdinEvidence } from "./ssh-stdin-source.ts";

interface Fitted {
  entry: RedirectedEntry;
  /** The characters left for the next source: none after a cut. */
  left: number;
}

/** The entry of `source`, cut where it takes more than `room` characters.
 *  `undefined` when it does not fit. The cut goes through redacted text, so it
 *  never leaves the start of a credential that redaction removes whole. */
export function fittedEntry(
  call: number,
  source: StdinEvidence,
  room: number,
): Fitted | undefined {
  const { content } = source;
  if (source.path === undefined || content === undefined)
    return within(entryOf(call, source), room);
  // Where the reader stopped, a credential may be cut already.
  const text =
    source.status === "truncated" ? withoutOpenEnd(content) : content;
  const metadata = shortenedMetadata(source);
  const headed = (head: string): RedirectedEntry =>
    entryOf(call, { ...metadata, content: head });
  const marked = entryOf(
    call,
    { ...metadata, content: omittedOnly(content) },
    "",
  );
  if (text === "" && content !== "") return within(marked, room);
  const whole = within(
    text === content ? entryOf(call, source) : headed(text),
    room,
  );
  if (whole !== undefined) return whole;
  // The signals grow with the head, so the search measures the whole entry.
  const head = headWithin(redactedText(text) ?? "", room - 2, (value) =>
    evidenceJson([headed(String(value))]),
  );
  const cut = within(head === undefined ? marked : headed(head), room);
  return cut && { ...cut, left: 0 };
}

function within(entry: RedirectedEntry, room: number): Fitted | undefined {
  const left = room - evidenceJson([entry]).length;
  return left < 0 ? undefined : { entry, left };
}

/** `text` as the evidence shows it. The redaction reads the serialized text,
 *  where it may take the backslash of an escaped quote. */
function redactedText(text: string): string | undefined {
  const quoted = evidenceJson(text)
    .slice(1, -1)
    .replace(/\\[\s\S]|"/g, (part) => (part === '"' ? '\\"' : part));
  try {
    const parsed: unknown = JSON.parse(`"${quoted}"`);
    return typeof parsed === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
}
