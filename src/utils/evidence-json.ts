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
 *
 * Object keys are not redacted per key. The whole-text pass sees them only
 * after serialization, with their quotes escaped, so a quoted credential in a
 * key is not caught.
 *
 * `map` runs first on every value, including the root, so bigint and circular
 * values become strings that are redacted like any other.
 */
import { redactSecrets } from "./redact.ts";

// The BEGIN/END marker shapes redact.ts uses for private keys, including the
// `PGP PRIVATE KEY BLOCK` form. The capture group makes `split` keep them.
const KEY_MARKER =
  /(-----(?:BEGIN|END) (?:[A-Z ]*PRIVATE KEY(?: BLOCK)?)-----)/;

// A credential value wrapped onto later lines: runs of 16+ base64-like
// characters with upper, lower and digit after a line break or tab. Serialized
// first, the escaped break was part of the value and the whole run was
// redacted; in the raw string the break ends the match, and the whole-text
// pass will not extend a value that already reads as a marker.
const WRAPPED_VALUE =
  /(\[REDACTED:credential\])(?:[\t\n\v\f\r]+(?=[A-Za-z0-9+/=_-]*[0-9])(?=[A-Za-z0-9+/=_-]*[a-z])(?=[A-Za-z0-9+/=_-]*[A-Z])[A-Za-z0-9+/=_-]{16,}(?=\s|["'`]|$))+/g;

function redactSegment(part: string): string {
  const redacted = redactSecrets(part);
  // Extend only markers this pass made, never one already in the input.
  return part.includes("[REDACTED:")
    ? redacted
    : redacted.replace(WRAPPED_VALUE, "$1");
}

/** Redact around private-key markers, not through them, so the whole-text
 *  pass still sees each marker. */
function redactAroundKeyMarkers(text: string): string {
  return text
    .split(KEY_MARKER)
    .map((part, index) => (index % 2 === 1 ? part : redactSegment(part)))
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
