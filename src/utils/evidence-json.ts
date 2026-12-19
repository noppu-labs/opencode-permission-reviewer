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
// `PGP PRIVATE KEY BLOCK` form. The capture group makes `split` keep them.
const KEY_MARKER =
  /(-----(?:BEGIN|END) (?:[A-Z ]*PRIVATE KEY(?: BLOCK)?)-----)/;

/** Redact the text between private-key markers, leaving the markers verbatim.
 *  Odd entries of the split are the markers. Redacting each segment on its own
 *  means no rule can consume a marker, so the whole-text pass still sees it. */
function redactAroundKeyMarkers(text: string): string {
  return text
    .split(KEY_MARKER)
    .map((part, index) => (index % 2 === 1 ? part : redactSecrets(part)))
    .join("");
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
        ? redactAroundKeyMarkers(mapped)
        : mapped;
    },
    2,
  );
  return typeof text === "string" ? redactSecrets(text) : text;
}
