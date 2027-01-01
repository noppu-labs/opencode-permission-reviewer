// The check on an approval when another plugin left a message on a question,
// and how that message is added to a question.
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
 *  redacted, at most 300 characters. Undefined when it is blank. */
function messageText(message: string | undefined): string | undefined {
  if (message === undefined) return undefined;
  const text = shortened(redactSecrets(message));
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
  if (messageText(envelope.pluginQuestion) === undefined) return undefined;
  if (config.otherPluginAskStrictness === "permissive") return undefined;
  if (config.otherPluginAskStrictness === "strict")
    return config.escalationMode === "deny"
      ? ALLOW_NOT_ENOUGH_DENIED
      : ALLOW_NOT_ENOUGH;
  return result.decision?.user_authorization === "high" ? undefined : NOT_CLEAR;
}

/** The result with the other plugin's message added to its reason: an
 *  escalation, or a denial that stands for one. Any other result is returned as
 *  the same object. */
export function withPluginMessage(
  result: ReviewExecutionResult,
  message: string | undefined,
): ReviewExecutionResult {
  const text = messageText(message);
  if (
    text === undefined ||
    result.decisionSource === "manual-superseded" ||
    (result.kind !== "escalate" &&
      !(result.kind === "deny" && result.escalationDisposition === "deny"))
  )
    return result;
  return {
    ...result,
    reason: `${boundedText(result.reason, REASON_ROOM)}${MESSAGE_PREFIX}${text}`,
  };
}
