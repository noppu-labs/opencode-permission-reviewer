/*
 * JSON serialization for model-facing evidence that redacts each string
 * before it is quoted.
 *
 * Serializing first and redacting the whole text afterwards escapes the quotes
 * inside string values (`token = "x"` becomes `token = \"x\"`), so the
 * quote-aware redaction rules no longer match. Redacting each string value
 * inside the `JSON.stringify` replacer sees the original text. Object keys are
 * not rewritten here; the whole-text pass at the truncate boundary still
 * covers them.
 *
 * `map` runs first on every value, including the root, so a caller can turn
 * values JSON cannot represent (bigint, circular references) into strings that
 * are then redacted like any other string.
 */
import { redactSecrets } from "./redact.ts";

export function evidenceJson(
  value: unknown,
  map?: (item: unknown) => unknown,
): string {
  return JSON.stringify(
    value,
    (_key, item: unknown) => {
      const mapped = map ? map(item) : item;
      return typeof mapped === "string" ? redactSecrets(mapped) : mapped;
    },
    2,
  );
}
