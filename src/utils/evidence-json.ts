/*
 * JSON serialization for model-facing evidence.
 *
 * Serializing first and redacting the whole text afterwards escapes the quotes
 * inside string values (`token = "x"` becomes `token = \"x\"`), so the
 * quote-aware redaction rules no longer match. Each string is therefore
 * redacted before it is quoted, inside the `JSON.stringify` replacer, where
 * the rules see the original text.
 *
 * Private-key markers are the exception: they are left in place for the
 * per-string pass and redacted by one whole-text pass over the serialized
 * output. A key split across several strings (header in one, body in the next,
 * end marker in a third) is only recognisable as one block in the joined text,
 * and redacting the lone header on its own would hide it from that pass.
 * Object keys are covered by the same whole-text pass.
 *
 * `map` runs first on every value, including the root, so a caller can turn
 * values JSON cannot represent (bigint, circular references) into strings that
 * are then redacted like any other string.
 */
import { redactSecrets } from "./redact.ts";

// The BEGIN/END marker shapes redact.ts uses for private keys, including the
// `PGP PRIVATE KEY BLOCK` form.
const KEY_MARKER = /-----(?:BEGIN|END) (?:[A-Z ]*PRIVATE KEY(?: BLOCK)?)-----/g;

// Control characters tried in turn as the mask delimiter. No redaction rule
// matches or rewrites a control character, and the first one absent from the
// string is used, so restoring cannot touch text that was already there.
const DELIMITERS = ["\u0001", "\u0002", "\u0003", "\u0004", "\u0005", "\u0006"];

function redactKeepingKeyMarkers(text: string): string {
  const delimiter = DELIMITERS.find((candidate) => !text.includes(candidate));
  if (delimiter === undefined || text.search(KEY_MARKER) < 0) {
    return redactSecrets(text);
  }
  const markers: string[] = [];
  const masked = text.replace(KEY_MARKER, (marker) => {
    markers.push(marker);
    return `${delimiter}${markers.length - 1}${delimiter}`;
  });
  return redactSecrets(masked).replace(
    new RegExp(`${delimiter}(\\d+)${delimiter}`, "g"),
    (_whole, index: string) => markers[Number(index)] ?? "",
  );
}

export function evidenceJson(
  value: unknown,
  map?: (item: unknown) => unknown,
): string {
  const text = JSON.stringify(
    value,
    (_key, item: unknown) => {
      const mapped = map ? map(item) : item;
      return typeof mapped === "string"
        ? redactKeepingKeyMarkers(mapped)
        : mapped;
    },
    2,
  );
  return typeof text === "string" ? redactSecrets(text) : text;
}
