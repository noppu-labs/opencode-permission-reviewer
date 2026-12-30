import { REDACT, redactSecrets } from "../../utils/redact.ts";

const PREFIX = "The reviewer's model could not answer: ";
const MAX_MESSAGE_LENGTH = 300;
const MAX_INPUT_LENGTH = 4_000;

// A marker of redactSecrets belongs to the word it touches.
const WORD = /(?:\[REDACTED:[a-z-]+\]|[^\s"'`<>(){}[\],;|])+/g;
const LAST_WORD = /[\s"'`<>(){}[\],;|][^\s"'`<>(){}[\],;|]*$/;
const ONLY_MARKER = /^\[REDACTED:[a-z-]+\]$/;
const HOST_PATH_QUERY = /^([a-z][a-z0-9+.-]*:\/\/[^/?]*)?([^?]*)(\?.+)?$/i;

function isKeyLike(text: string): boolean {
  if (/\[REDACTED:|(?:^|[^A-Za-z0-9])sk-.{17}/.test(text)) return true;
  if (text.length < 20 || !/\d/.test(text)) return false;
  return (text.match(/[A-Za-z0-9]+/g) ?? []).some(
    (piece) =>
      (piece.length >= 16 && /[a-z]/i.test(piece) && /\d/.test(piece)) ||
      (/[a-z]/.test(piece) &&
        /[A-Z]/.test(piece) &&
        (
          piece.match(
            /[a-z](?=[A-Z0-9])|[A-Z](?=[a-z0-9])|[0-9](?=[A-Za-z])/g,
          ) ?? []
        ).length >= 6),
  );
}

/** Hides a key-like word whole. A URL keeps its scheme and host. */
function redactWord(word: string): string {
  const core = word.replace(/[.:!?]+$/, "");
  if (ONLY_MARKER.test(core)) return word;
  const [, host = "", path = "", query] = HOST_PATH_QUERY.exec(core) ?? [];
  const hidden = `${host && "/"}${REDACT("token")}`;
  return [
    host,
    isKeyLike(path) ? hidden : path,
    query === undefined ? "" : `?${REDACT("token")}`,
    word.slice(core.length),
  ].join("");
}

export function modelErrorReason(message: unknown): string {
  const text = typeof message === "string" ? message : "";
  // A half word at the end could be a cut key, which no longer looks like one.
  const bounded =
    text.length > MAX_INPUT_LENGTH
      ? text.slice(0, MAX_INPUT_LENGTH).replace(LAST_WORD, "")
      : text;
  // Redact before the second cut, for the same reason.
  const redacted = redactSecrets(bounded).replace(WORD, redactWord).trim();
  const shown =
    redacted.length > MAX_MESSAGE_LENGTH
      ? `${redacted.slice(0, MAX_MESSAGE_LENGTH - 3)}...`
      : redacted;
  return `${PREFIX}${shown || "unknown error"}`;
}
