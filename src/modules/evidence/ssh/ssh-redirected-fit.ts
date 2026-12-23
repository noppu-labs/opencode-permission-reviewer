// The entry of one redirected source, with its content cut to the room that is left.

import { evidenceJson } from "../../../utils/evidence-json.ts";
import { withoutOpenEnd } from "../files/evidence-content.ts";
import { outboundUrls, scriptHints } from "../files/evidence-signals.ts";
import {
  headWithin,
  omittedOnly,
  SHORTENED_REASON,
} from "../files/shortened-content.ts";
import type { RedirectedEntry } from "./ssh-redirected-entries.ts";
import type { StdinEvidence } from "./ssh-stdin-source.ts";

interface Fitted {
  entry: RedirectedEntry;
  /** The characters left for the next source: none after a cut to fit `room`. */
  left: number;
}

type Signals = RedirectedEntry["stdinSignals"];

/** The entry of `source`, cut where it takes more than `room` characters.
 *  `undefined` when it does not fit. The hints cover all that was read, also
 *  what the cut leaves out. `outboundUrls` skips an end that may be cut, and is
 *  left out when room is short. The hints are left out last. */
export function fittedEntry(
  call: number,
  source: StdinEvidence,
  room: number,
): Fitted | undefined {
  const { content } = source;
  if (source.path === undefined || !content)
    return within({ kind: "ssh-redirected-stdin", call, ...source }, room);
  // Where the reader stopped, a credential may be cut already.
  const text =
    source.status === "truncated" ? withoutOpenEnd(content) : content;
  const hints = scriptHints(content);
  const signals = { ...hints, outboundUrls: outboundUrls(text) };
  const { path, size, times } = source;
  const shortened = {
    source: "file",
    path,
    status: "truncated",
    reason: SHORTENED_REASON,
    ...(size === undefined ? {} : { size }),
    ...(times === undefined ? {} : { times }),
  } as const;
  const entryWith = (some?: Signals, shown?: string): RedirectedEntry => ({
    kind: "ssh-redirected-stdin",
    call,
    ...(some === undefined ? {} : { stdinSignals: some }),
    ...(shown === undefined ? source : { ...shortened, content: shown }),
  });
  const omitted = omittedOnly(content);
  const whole = text === content ? undefined : text || omitted;
  return (
    within(entryWith(signals, whole), room) ??
    // Long URLs could take the place of the content.
    cutEntry(text, room, (shown) => entryWith(signals, shown)) ??
    cutEntry(text, room, (shown) => entryWith(hints, shown)) ??
    asLast(within(entryWith(hints, omitted), room)) ??
    asLast(within(entryWith(undefined, omitted), room))
  );
}

/** The cut goes through redacted text, so it never leaves the start of a
 *  credential that redaction removes whole. */
function cutEntry(
  text: string,
  room: number,
  entryWith: (shown: string) => RedirectedEntry,
): Fitted | undefined {
  const share = within(entryWith(""), room)?.left ?? 0;
  const head = headWithin(redactedText(text) ?? "", share, evidenceJson);
  return head === undefined ? undefined : asLast(within(entryWith(head), room));
}

const asLast = (fitted: Fitted | undefined): Fitted | undefined =>
  fitted && { ...fitted, left: 0 };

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
