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
  redactCredentialsOnly,
} from "./redact.ts";

// A non-global copy, so `test` carries no `lastIndex` between calls.
const PEM_TRUNCATED_ONCE = new RegExp(PEM_TRUNCATED.source);
// A line a key body may hold besides key lines: blank, an armor checksum, or
// an encrypted-PEM or armor header field. A field value holds only letters,
// digits, spaces and `,.:/@_+=-`: a quote, `#`, shell operator, substitution,
// redirection or backslash inside a hidden header line could change how the
// visible text after the block parses.
const KEY_ARMOR_LINE =
  /^(?:|=[A-Za-z0-9+/]{4}|(?:Proc-Type|DEK-Info|Version|Comment|Hash|Charset): [A-Za-z0-9 ,.:/@_+=-]*)$/;
// The few characters between the markers of a `sed '/BEGIN/,/END/p'` range.
const SED_RANGE_BODY = /^[\s/,]{0,3}$/;
// A BEGIN or END private-key marker; the capture group keeps it in `split`.
const KEY_MARKER =
  /(-----(?:BEGIN|END) (?:[A-Z ]*PRIVATE KEY(?: BLOCK)?)-----)/;
const KEY_BASE64_LINE = /^[A-Za-z0-9+/]+={0,2}$/;
// A whole line that the backstop would redact as a key-shaped run.
const KEY_RUN_LINE = new RegExp(`^(?:${BASE64_RUN.source})$`);

function isKeyLine(line: string): boolean {
  return KEY_RUN_LINE.test(line) && isKeyShapedRun(line);
}

// The short last line of a key: base64 with a capital, a digit or padding.
// A short line of only lower-case letters and slashes, a word or a path,
// does not qualify.
function isKeyTail(line: string): boolean {
  return (
    isKeyLine(line) || (KEY_BASE64_LINE.test(line) && /[A-Z0-9=]/.test(line))
  );
}

// Strips spaces at both ends in linear time: `/ +$/` would rescan a run of
// inner spaces from every start position.
function trimSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line.charCodeAt(end - 1) === 32) end -= 1;
  return line.slice(0, end).replace(/^ +/, "");
}

// Whether the text between complete markers is a key: around armor lines,
// every line is a key-shaped run the backstop would redact, except that the
// last of two or more may be a short key tail. A command, a word or a path
// fails that. The few slashes, commas and spaces of a `sed '/BEGIN/,/END/p'`
// range hide nothing that runs; a quote there would. A line break may be
// escaped, once inside a string and again when that string is serialized,
// hence up to four backslashes. Lines are trimmed of spaces only, as in an
// indented YAML value; a tab, `# ` or `> ` prefix makes the body not a key,
// which blocks approval (safe).
function isKeyBody(body: string): boolean {
  if (SED_RANGE_BODY.test(body)) return true;
  const data = body
    .split(/\r?\n|\r|\\{1,4}r\\{1,4}n|\\{1,4}n/)
    .map(trimSpaces)
    .filter((line) => !KEY_ARMOR_LINE.test(line));
  return (
    data.length > 0 &&
    data.every((line, index) =>
      index > 0 && index === data.length - 1
        ? isKeyTail(line)
        : isKeyLine(line),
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

/** The credential rules applied to the text between private-key markers,
 *  with the markers left in place, as a serializer that redacts each string
 *  before the key rules see the joined text does. No credential rule can then
 *  consume a marker. */
export function redactCredentialsAroundKeys(text: string): string {
  return text
    .split(KEY_MARKER)
    .map((part, index) =>
      index % 2 === 1 ? part : redactCredentialsOnly(part),
    )
    .join("");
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
