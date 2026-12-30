import { REDACT, redactSecrets } from "../../utils/redact.ts";

const PREFIX = "The reviewer's model could not answer: ";
const MAX_MESSAGE_LENGTH = 300;
const MAX_INPUT_LENGTH = 4_000;

const DELIMITER = /[\s"'`<>(){}[\],;|]/;
const WORD = /(?:\[REDACTED:[a-z-]+\]|[^\s"'`<>(){}[\],;|])+/g;
const MARKER = /\[REDACTED:[a-z-]+\]/;
const ONLY_MARKER = /^\[REDACTED:[a-z-]+\]$/;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

function boundText(text: string): string {
  if (text.length <= MAX_INPUT_LENGTH) return text;
  const head = text.slice(0, MAX_INPUT_LENGTH);
  for (let i = head.length - 1; i >= 0; i--) {
    if (DELIMITER.test(head.charAt(i))) return head.slice(0, i);
  }
  return head;
}

function splitTrailingPunctuation(word: string): [string, string] {
  let end = word.length;
  while (end > 0 && ".:!?".includes(word.charAt(end - 1))) end--;
  return [word.slice(0, end), word.slice(end)];
}

function hasLetter(text: string): boolean {
  return /[A-Za-z]/.test(text);
}

function hasDigit(text: string): boolean {
  return /[0-9]/.test(text);
}

function hasSkKey(word: string): boolean {
  if (word.length < 20) return false;
  for (let i = 0; i <= word.length - 3; i++) {
    if (!word.startsWith("sk-", i)) continue;
    if (i === 0 || !/[A-Za-z0-9]/.test(word.charAt(i - 1))) return true;
  }
  return false;
}

function hidesSecretRun(piece: string): boolean {
  return (
    piece.length >= 20 &&
    hasLetter(piece) &&
    hasDigit(piece) &&
    /[A-Za-z0-9]{16,}/.test(piece)
  );
}

function isMixedCasePiece(piece: string): boolean {
  return (
    piece.length >= 12 && /[a-z]/.test(piece) && /[A-Z]/.test(piece.slice(1))
  );
}

function isAlnumSecretPiece(piece: string): boolean {
  const long = piece.length >= 16 && hasLetter(piece) && hasDigit(piece);
  return long || isMixedCasePiece(piece);
}

function hasAlnumSecret(word: string): boolean {
  if (word.length < 20 || !hasDigit(word)) return false;
  const pieces = word.match(/[A-Za-z0-9]+/g) ?? [];
  return pieces.some(isAlnumSecretPiece);
}

// Hiding a request ID as well costs nothing.
function isKeyLike(word: string): boolean {
  if (MARKER.test(word)) return true;
  if (hasSkKey(word)) return true;
  const runs = word.match(/[A-Za-z0-9_-]+/g) ?? [];
  return runs.some(hidesSecretRun) || hasAlnumSecret(word);
}

function redactUrl(word: string, prefixLength: number): string {
  const pathStart = word.indexOf("/", prefixLength);
  if (pathStart === -1) return word;
  const host = word.slice(0, pathStart);
  const path = word.slice(pathStart);
  return isKeyLike(path) ? `${host}/${REDACT("token")}` : word;
}

function processCore(word: string): string {
  if (ONLY_MARKER.test(word)) return word;
  const scheme = SCHEME.exec(word);
  if (scheme) return redactUrl(word, scheme[0].length);
  return isKeyLike(word) ? REDACT("token") : word;
}

function processWord(word: string): string {
  const query = word.indexOf("?");
  if (query > 0 && query < word.length - 1) {
    return `${processCore(word.slice(0, query))}?${REDACT("token")}`;
  }
  return processCore(word);
}

function processToken(word: string): string {
  const [core, tail] = splitTrailingPunctuation(word);
  if (core.length === 0) return word;
  return `${processWord(core)}${tail}`;
}

export function modelErrorReason(message: unknown): string {
  if (typeof message !== "string") return `${PREFIX}unknown error`;
  const bounded = boundText(message);
  const redacted = redactSecrets(bounded).replace(WORD, processToken).trim();
  if (redacted.length === 0) return `${PREFIX}unknown error`;
  // Redact before the cut: a cut key no longer looks like one.
  const text =
    redacted.length > MAX_MESSAGE_LENGTH
      ? `${redacted.slice(0, MAX_MESSAGE_LENGTH - 3)}...`
      : redacted;
  return `${PREFIX}${text}`;
}
