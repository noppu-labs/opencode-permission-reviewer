// Prompt text bounding: redaction-aware truncation, middle elision, stable JSON and recency-first block budgets.

import { evidenceJson } from "../../../utils/evidence-json.ts";
import { redactSecrets } from "../../../utils/redact.ts";

export function truncate(value: string, max: number): string {
  // Redact secrets before measuring/truncating so a credential can never slip
  // through because its surrounding text was chopped at a budget boundary.
  return truncateRedacted(redactSecrets(value), max);
}

/** `truncate` for text that is already redacted. */
export function truncateRedacted(value: string, max: number): string {
  if (value.length <= max) return value;
  const omitted = value.length - max;
  const marker = `\n<truncated characters="${omitted}" />`;
  return `${value.slice(0, Math.max(0, max - marker.length))}${marker.slice(0, max)}`;
}

/** Elide the middle of an over-long command, keeping head and tail: the head
 *  names the executable and flags, the tail carries trailing redirections and
 *  compound tails (`… ; rm -rf`), so both ends must reach the reviewer. */
export function elideMiddle(value: string, max: number): string {
  if (value.length <= max) return value;
  const omitted = value.length - Math.floor(max * 0.8);
  const head = Math.floor(max * 0.5);
  const tail = Math.floor(max * 0.3);
  return `${value.slice(0, head)}<elided characters="${omitted}" />${value.slice(-tail)}`;
}

// What a cut keeps or drops whole: redaction marks, earlier elision marks and characters made of two code units.
const UNSPLIT =
  /\[REDACTED:[a-z]{1,16}\]| <elided characters="(\d{1,9})" \/>|[\u{10000}-\u{10FFFF}]/gu;

/** `elideMiddle` for redacted text; a cut never splits an `UNSPLIT` match, and an earlier mark in the cut adds its count.
 *  Keep the space before the mark: without it the second redaction reads `token: ma<elided` as one value.
 *  `max` must leave room for the mark (from 160 on). */
export function elideRedacted(value: string, max: number): string {
  if (value.length <= max) return value;
  let head = Math.floor(max * 0.5);
  let tail = value.length - Math.floor(max * 0.3);
  for (const { 0: mark, index } of value.matchAll(UNSPLIT)) {
    const end = index + mark.length;
    if (index < head && head < end) head = index;
    if (index < tail && tail < end) tail = end;
  }
  let omitted = tail - head;
  for (const { 0: mark, index, 1: elided } of value.matchAll(UNSPLIT)) {
    const end = index + mark.length;
    if (elided !== undefined && index >= head && end <= tail)
      omitted += Number(elided) - mark.length;
  }
  return `${value.slice(0, head)} <elided characters="${omitted}" />${value.slice(tail)}`;
}

/** Redacted text cut to `max` characters, ellipsis included, never inside an `UNSPLIT` match. */
export function clipRedacted(value: string, max: number): string {
  if (value.length <= max) return value;
  let cut = max - 2;
  for (const { 0: mark, index } of value.matchAll(UNSPLIT)) {
    const end = index + mark.length;
    if (index < cut && cut < end) {
      cut = index;
      break;
    }
  }
  return `${value.slice(0, cut)} …`;
}

/** Tail-preserving truncation for recency-sensitive content: when a budget cut
 *  is unavoidable, the END (most recent content) survives, unlike `truncate`
 *  which keeps the head. */
export function truncateKeepEnd(value: string, max: number): string {
  const redacted = redactSecrets(value);
  if (redacted.length <= max) return redacted;
  const omitted = redacted.length - max;
  const marker = `<truncated characters="${omitted}" />\n`;
  const available = Math.max(0, max - marker.length);
  return `${marker.slice(0, max)}${available === 0 ? "" : redacted.slice(-available)}`;
}

export function stableJson(value: unknown, max: number): string {
  try {
    const seen = new WeakSet<object>();
    const text = evidenceJson(value, (item) => {
      if (typeof item === "bigint") return item.toString();
      if (typeof item === "object" && item !== null) {
        if (seen.has(item)) return "[Circular]";
        seen.add(item);
      }
      return item;
    });
    return truncate(text ?? String(value), max);
  } catch {
    return truncate(String(value), max);
  }
}

export function keepMostRecentBlocks(
  blocks: string[],
  maxChars: number,
): string {
  const selected: string[] = [];
  let remaining = maxChars;
  for (const block of [...blocks].reverse()) {
    if (remaining <= 0) break;
    const separator = selected.length === 0 ? 0 : 2;
    if (remaining <= separator) break;
    const bounded = boundedBlock(block, remaining - separator);
    if (bounded === undefined) break;
    selected.push(bounded);
    remaining -= bounded.length + separator;
  }
  return selected.reverse().join("\n\n");
}

/** The block redacted and, when over budget, middle-elided; `undefined` when
 *  even the elided block does not fit. */
function boundedBlock(block: string, budget: number): string | undefined {
  const redacted = redactSecrets(block);
  const bounded =
    redacted.length <= budget ? redacted : elideMiddle(redacted, budget);
  return bounded.length > budget ? undefined : bounded;
}
