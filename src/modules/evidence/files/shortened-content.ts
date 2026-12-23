// One evidence content shortened to its head and an omitted-characters
// marker, and the record fields that say it was shortened.

export type EvidenceRecord = Record<string, unknown>;
export type Serialize = (value: unknown) => string;
type Shortened<T> = Omit<
  T,
  "status" | "reason" | "includedBytes" | "includedSha256"
> & { status: "truncated"; reason: string };

const SHORTENED_REASON = "shortened to fit the evidence limit";
const MINIMUM_HEAD = 200;
const DROPPED_WHEN_SHORTENED: ReadonlySet<string> = new Set([
  "includedBytes",
  "includedSha256",
  "reason",
]);

export function quotedLength(text: string, serialize: Serialize): number {
  return serialize(text).length - 2;
}

/** The record's fields with status `truncated` and the shortened reason, and
 *  without the byte count and digest, which describe the bytes read. */
export function shortenedMetadata<T extends object>(original: T): Shortened<T> {
  const record: EvidenceRecord = {};
  for (const [key, value] of Object.entries(original)) {
    if (DROPPED_WHEN_SHORTENED.has(key)) continue;
    // The reason goes right after the status.
    record[key] = key === "status" ? "truncated" : value;
    if (key === "status") record.reason = SHORTENED_REASON;
  }
  record.status = "truncated";
  record.reason = SHORTENED_REASON;
  return record as Shortened<T>;
}

export function omittedOnly(text: string): string {
  return `<omitted characters="${text.length}" />`;
}

function headAndMarker(text: string, keep: number): string {
  const end = /[\uD800-\uDBFF]/.test(text.charAt(keep - 1)) ? keep - 1 : keep;
  const head = text.slice(0, end);
  return `${head}\n<omitted characters="${text.length - head.length}" />`;
}

/** The longest head of `text`, with its omitted marker, that serializes
 *  within `share` characters; none when it would keep under MINIMUM_HEAD. */
export function headWithin(
  text: string,
  share: number,
  serialize: Serialize,
): string | undefined {
  let low = MINIMUM_HEAD;
  let high = Math.min(text.length - 1, share);
  let best: string | undefined;
  while (low <= high) {
    const keep = Math.floor((low + high) / 2);
    const content = headAndMarker(text, keep);
    if (quotedLength(content, serialize) <= share) {
      best = content;
      low = keep + 1;
    } else {
      high = keep - 1;
    }
  }
  return best;
}

/** Every content replaced by its omitted marker. */
export function contentsAtMarker(records: EvidenceRecord[]): EvidenceRecord[] {
  return records.map((record) =>
    typeof record.content === "string"
      ? { ...shortenedMetadata(record), content: omittedOnly(record.content) }
      : record,
  );
}
