// Whether secret redaction hides part of the pending-permission section.

import {
  hasPrivateKeyHeader,
  redactCredentialsAroundKeys,
  redactionHidesKeyText,
  redactionHidesPart,
  redactionHidesTail,
} from "../../../utils/redaction-hides-part.ts";

/** The section serialized as `stableJson` does, before any redaction or
 *  truncation, so a private key split across strings can be seen whole.
 *  `mapString` rewrites each string value first. Unlike `stableJson` it
 *  throws when the section cannot be serialized (a throwing getter or
 *  `toJSON`) instead of falling back to `String(value)`. */
function rawJson(
  value: unknown,
  mapString: (text: string) => string = (text: string): string => text,
): string {
  const seen = new WeakSet<object>();
  const text = JSON.stringify(
    value,
    (_key, item: unknown) => {
      if (typeof item === "bigint") return mapString(item.toString());
      if (typeof item === "string") return mapString(item);
      if (typeof item === "object" && item !== null) {
        if (seen.has(item)) return mapString("[Circular]");
        seen.add(item);
      }
      return item;
    },
    2,
  );
  return text ?? String(value);
}

function textHidesPart(text: string): boolean {
  return redactionHidesTail(text) || redactionHidesKeyText(text);
}

/** Whether secret redaction hides part of the section: within one string or
 *  key, or across strings once serialized (a header in one string and its key
 *  text in the next, or a `toJSON` value). The serialized text is checked as
 *  is and with each string's credentials redacted first, because a credential
 *  that shrinks to a marker can pull key-looking text or an end marker within
 *  reach of a header. A section that cannot be serialized counts as hidden. */
export function redactionHidesSection(section: unknown): boolean {
  try {
    if (redactionHidesPart(section)) return true;
    const raw = rawJson(section);
    // The credential rules cannot create a header, so without one in the
    // raw text neither text hides anything.
    if (!hasPrivateKeyHeader(raw)) return false;
    if (textHidesPart(raw)) return true;
    const reduced = rawJson(section, redactCredentialsAroundKeys);
    return reduced !== raw && textHidesPart(reduced);
  } catch {
    return true;
  }
}
