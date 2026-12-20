// The last resorts when evidence records are over the limit even with every
// content at its omitted marker: middle records replaced by a count, then a
// cut at the limit.

import type { EvidenceRecord, Serialize } from "./shortened-content.ts";

export function slicedText(
  text: string,
  maxChars: number,
  label: string,
): string {
  return `${text.slice(0, maxChars)}\n<${label}_truncated characters="${text.length - maxChars}" />`;
}

function withMiddleOmitted(
  records: EvidenceRecord[],
  count: number,
): EvidenceRecord[] {
  const kept = records.length - count;
  const front = Math.ceil(kept / 2);
  return [
    ...records.slice(0, front),
    { kind: "omitted_records", count },
    ...records.slice(records.length - (kept - front)),
  ];
}

/** The fewest middle records replaced by one count marker, keeping the first
 *  and the last record; cut at the limit if even that is too long. */
export function middleOmitted(
  records: EvidenceRecord[],
  maxChars: number,
  label: string,
  serialize: Serialize,
): string {
  if (records.length <= 2) {
    return slicedText(serialize(records), maxChars, label);
  }
  let low = 1;
  let high = records.length - 2;
  let best: string | undefined;
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const text = serialize(withMiddleOmitted(records, count));
    if (text.length <= maxChars) {
      best = text;
      high = count - 1;
    } else {
      low = count + 1;
    }
  }
  return (
    best ??
    slicedText(
      serialize(withMiddleOmitted(records, records.length - 2)),
      maxChars,
      label,
    )
  );
}
