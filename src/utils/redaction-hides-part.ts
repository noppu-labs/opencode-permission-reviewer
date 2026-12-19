/*
 * Whether secret redaction hides part of an action from the reviewer.
 *
 * redactSecrets (redact.ts) replaces a private key with a marker. That is
 * right for a key, but a key marker can also cover text that is not key text:
 * a command between two markers, the rest of the string after a header with
 * key text near it, or a payload after a header that is only named. These
 * predicates read the input with the same regexes and redact nothing, so a
 * caller can refuse automatic approval when the reviewer would see less than
 * the whole action.
 */
import {
  applyRules,
  BASE64_RUN,
  isKeyShapedRun,
  KEY_RULES,
  PEM_BLOCK,
  PEM_HEADER,
  PEM_HEADERS,
  PEM_TRUNCATED,
  REDACT,
} from "./redact.ts";

// A non-global copy, so `test` carries no `lastIndex` between calls.
const PEM_TRUNCATED_ONCE = new RegExp(PEM_TRUNCATED.source);
// A line a key body may hold besides base64: blank, an armor checksum, or an
// encrypted-PEM or armor header field.
const KEY_ARMOR_LINE =
  /^(?:|=[A-Za-z0-9+/]{4}|(?:Proc-Type|DEK-Info|Version|Comment|Hash|Charset): [\w .,-]*)$/;
const KEY_BASE64_LINE = /^[A-Za-z0-9+/]+={0,2}$/;

// Whether the text between complete markers is a key: full base64 lines,
// around armor lines, of which only the last may be short. A command needs a
// space, an operator or a call, and a lone word is too short for a line. The
// few symbols of a `sed '/BEGIN/,/END/p'` range hide nothing that runs. A line
// break may be escaped, once inside a string and again when that string is
// serialized, hence up to four backslashes. Lines are trimmed of spaces only,
// as in an indented YAML value; a tab, `# ` or `> ` prefix makes the body not
// a key, which blocks approval (safe).
function isKeyBody(body: string): boolean {
  if (body.length <= 3 && !/[A-Za-z0-9]/.test(body)) return true;
  const data = body
    .split(/\r?\n|\r|\\{1,4}r\\{1,4}n|\\{1,4}n/)
    .map((line) => line.replace(/^ +| +$/g, ""))
    .filter((line) => !KEY_ARMOR_LINE.test(line));
  return (
    data.length > 0 &&
    data.every(
      (line, index) =>
        KEY_BASE64_LINE.test(line) &&
        (line.length >= 40 || (index > 0 && index === data.length - 1)),
    )
  );
}

/** Whether redaction hides text after a private-key header that is not key
 *  text: a complete block whose body is not a key, or a header with key text
 *  within 256 characters and no end marker, which redacts to the end. */
export function redactionHidesTail(input: string): boolean {
  let hidden = false;
  const rest = input.replace(PEM_BLOCK, (_block, body: string) => {
    if (!isKeyBody(body)) hidden = true;
    return REDACT("pem");
  });
  return hidden || PEM_TRUNCATED_ONCE.test(rest);
}

/** Whether redaction hides key-shaped base64 runs after a private-key header
 *  that the two key rules leave in place. The runs are checked before the
 *  credential rules, so a run inside a credential also counts. */
export function redactionHidesKeyText(input: string): boolean {
  return applyRules(input, KEY_RULES)
    .split(PEM_HEADERS)
    .slice(1)
    .some((part) => part.match(BASE64_RUN)?.some(isKeyShapedRun) ?? false);
}

/** Whether `input` holds a private-key header. */
export function hasPrivateKeyHeader(input: string): boolean {
  return PEM_HEADER.test(input);
}

function stringHidesPart(text: string): boolean {
  return redactionHidesTail(text) || redactionHidesKeyText(text);
}

// One step of the walk: true when `item` hides part of the value; otherwise
// queues its children (array items, object values) once per object.
function visitHidesPart(
  item: unknown,
  seen: Set<object>,
  pending: unknown[],
): boolean {
  if (typeof item === "string") return stringHidesPart(item);
  if (typeof item !== "object" || item === null || seen.has(item)) return false;
  seen.add(item);
  if (Array.isArray(item)) {
    for (const child of item) pending.push(child);
    return false;
  }
  for (const [key, child] of Object.entries(item)) {
    if (hasPrivateKeyHeader(key)) return true;
    pending.push(child);
  }
  return false;
}

/** Whether redaction hides part of `value`: a string whose redaction hides
 *  text or key-shaped runs, or an object key with a private-key header. Keys
 *  are redacted only with the serialized text, so a header there may hide the
 *  fields after it. */
export function redactionHidesPart(value: unknown): boolean {
  const seen = new Set<object>();
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    if (visitHidesPart(pending.pop(), seen, pending)) return true;
  }
  return false;
}
