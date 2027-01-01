// The check on an approval when another plugin left a message on a question,
// and which results may show that message.
import { stripVTControlCharacters } from "node:util";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import { shortened } from "./deterministic-results.ts";
import { NOT_CLEAR } from "./steering-gate.ts";

export const ALLOW_NOT_ENOUGH =
  "The reviewer would allow this, but you decide on it.";
export const ALLOW_NOT_ENOUGH_DENIED =
  'The reviewer would allow this, but only the user may, and escalationMode is "deny", so it is denied.';

const REMOVED = /[\p{Cf}\p{Cc}\u3164\u2800]|[\u{E0100}-\u{E01EF}]/gu;
const SPACES = new Set(["\t", "\n", "\r", "\v", "\f", "\u0085"]);
const MESSAGE_LIMIT = 16_000;

/** One line of at most 300 characters with secrets redacted; undefined when it
 *  is not a string or is blank. */
export function pluginMessageText(message: unknown): string | undefined {
  if (typeof message !== "string") return undefined;
  const trimmed = message.trim();
  const bounded =
    trimmed.length > MESSAGE_LIMIT
      ? `${trimmed.slice(0, MESSAGE_LIMIT).replace(/\S{0,512}$/, "")}…`
      : trimmed;
  const cleaned = stripVTControlCharacters(bounded).replace(REMOVED, (char) =>
    SPACES.has(char) ? " " : "",
  );
  const text = shortened(redactSecrets(cleaned));
  return text === "" ? undefined : text;
}

/** `strict` still reviews: OpenCode may answer the question with yes by
 *  itself, so the reviewer's no must count. */
export function pluginQuestionAllowBlocked(
  result: ReviewExecutionResult,
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): string | undefined {
  if (envelope.pluginQuestion === undefined) return undefined;
  if (config.otherPluginAskStrictness === "permissive") return undefined;
  if (config.otherPluginAskStrictness === "strict")
    return config.escalationMode === "deny"
      ? ALLOW_NOT_ENOUGH_DENIED
      : ALLOW_NOT_ENOUGH;
  return result.decision?.user_authorization === "high" ? undefined : NOT_CLEAR;
}

/** Only a question gets the message: a denial's text stays in the session, where
 *  the next review would read it. */
export function shownPluginMessage(
  result: ReviewExecutionResult,
  message: string | undefined,
): string | undefined {
  if (
    message === undefined ||
    result.kind !== "escalate" ||
    result.decisionSource === "manual-superseded"
  )
    return undefined;
  return message;
}
