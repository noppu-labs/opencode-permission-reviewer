// The check on an approval when another plugin left a message on a question,
// and how that message is added to a question.
import { stripVTControlCharacters } from "node:util";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import { boundedText } from "../../status/services/ui-status-extras.ts";
import { shortened } from "./deterministic-results.ts";
import { NOT_CLEAR } from "./steering-gate.ts";

export const ALLOW_NOT_ENOUGH =
  "The reviewer would allow this, but you decide on it.";
export const ALLOW_NOT_ENOUGH_DENIED =
  'The reviewer would allow this, but only the user may, and escalationMode is "deny", so it is denied.';

const MESSAGE_PREFIX = " Message from another plugin: ";
const REASON_ROOM = 1_600;

/** The message as shown to the user: one line without control characters,
 *  redacted, at most 300 characters. Undefined when it is not a string or is
 *  blank. */
export function pluginMessageText(message: unknown): string | undefined {
  if (typeof message !== "string") return undefined;
  const text = shortened(redactSecrets(stripVTControlCharacters(message)));
  return text === "" ? undefined : text;
}

/** Why an allow does not count when another plugin left a message on the
 *  question. `strict` still reviews: OpenCode may answer the question with yes
 *  by itself, so the reviewer's no must count. */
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

/** The result with the other plugin's message added to its reason, for a
 *  question only. Any other result is returned as the same object: a denial's
 *  text stays in the session, where the next review would read it. */
export function withPluginMessage(
  result: ReviewExecutionResult,
  text: string | undefined,
): ReviewExecutionResult {
  if (
    text === undefined ||
    result.decisionSource === "manual-superseded" ||
    result.kind !== "escalate"
  )
    return result;
  return {
    ...result,
    reason: `${boundedText(result.reason, REASON_ROOM)}${MESSAGE_PREFIX}${text}`,
  };
}
