// Evidence records serialized within a character limit. Over the limit, long
// `content` strings are shortened to their head with an omitted-characters
// marker, so every record stays visible. Only when the records without their
// content are still too long are middle records replaced by a count, keeping
// the first and the last, and as a last resort the text is cut at the limit.
//
// Cutting happens on the redacted text: the records are serialized once, as
// they would be sent, and parsed back, so a cut never leaves the start of a
// credential that redaction would have caught whole.

import { evidenceJson } from "../../../utils/evidence-json.ts";
import { middleOmitted, slicedText } from "./omitted-records.ts";
import {
  contentsAtMarker,
  type EvidenceRecord,
  headWithin,
  omittedOnly,
  quotedLength,
  type Serialize,
  shortenedMetadata,
} from "./shortened-content.ts";

interface Candidate {
  original: EvidenceRecord;
  text: string;
  cost: number;
  share: number;
}

interface Built {
  record: EvidenceRecord;
  atFloor: boolean;
}

export function boundedEvidenceJson(
  records: Array<EvidenceRecord>,
  maxChars: number,
  label: string,
  serialize: Serialize = evidenceJson,
): string {
  const serialized = serialize(records);
  if (serialized.length <= maxChars) return serialized;
  const redacted = parsedRecords(serialized);
  if (redacted === undefined) return slicedText(serialized, maxChars, label);
  return (
    shortenedContents(redacted, maxChars, serialize) ??
    middleOmitted(contentsAtMarker(redacted), maxChars, label, serialize)
  );
}

function parsedRecords(serialized: string): EvidenceRecord[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const records: EvidenceRecord[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return undefined;
    }
    records.push(item as EvidenceRecord);
  }
  return records;
}

function built(candidate: Candidate, serialize: Serialize): Built {
  if (candidate.share >= candidate.cost) {
    return { record: candidate.original, atFloor: false };
  }
  const head = headWithin(candidate.text, candidate.share, serialize);
  return {
    record: {
      ...shortenedMetadata(candidate.original),
      content: head ?? omittedOnly(candidate.text),
    },
    atFloor: head === undefined,
  };
}

/** Smallest contents first: each gets its whole length or an equal part of
 *  what is left. */
function allocate(candidates: Candidate[], room: number): void {
  const bySize = [...candidates].sort((a, b) => a.cost - b.cost);
  let remaining = Math.max(0, room);
  for (const [index, candidate] of bySize.entries()) {
    const fair = Math.floor(remaining / (bySize.length - index));
    candidate.share = Math.min(candidate.cost, fair);
    remaining -= candidate.share;
  }
}

function contentCandidates(
  records: EvidenceRecord[],
  serialize: Serialize,
): Map<number, Candidate> {
  const candidates = new Map<number, Candidate>();
  for (const [index, record] of records.entries()) {
    if (typeof record.content !== "string") continue;
    candidates.set(index, {
      original: record,
      text: record.content,
      cost: quotedLength(record.content, serialize),
      share: 0,
    });
  }
  return candidates;
}

/** The records with every long content shortened to fit `maxChars`, or none
 *  when the records do not fit even with every content at its marker. */
function shortenedContents(
  records: EvidenceRecord[],
  maxChars: number,
  serialize: Serialize,
): string | undefined {
  const candidates = contentCandidates(records, serialize);
  if (candidates.size === 0) return undefined;
  const empty = records.map((record, index) =>
    candidates.has(index)
      ? { ...shortenedMetadata(record), content: "" }
      : record,
  );
  allocate([...candidates.values()], maxChars - serialize(empty).length);
  for (;;) {
    const results = new Map<number, Built>();
    for (const [index, candidate] of candidates) {
      results.set(index, built(candidate, serialize));
    }
    const text = serialize(
      records.map((record, index) => results.get(index)?.record ?? record),
    );
    if (text.length <= maxChars) return text;
    // Lower the largest share that can still shrink and try again.
    const largest = [...candidates.entries()]
      .filter(
        ([index, candidate]) =>
          candidate.share > 0 && results.get(index)?.atFloor === false,
      )
      .map(([, candidate]) => candidate)
      .sort((a, b) => b.share - a.share)[0];
    if (largest === undefined) return undefined;
    largest.share = Math.max(0, largest.share - (text.length - maxChars));
  }
}
