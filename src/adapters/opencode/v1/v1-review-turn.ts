import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../../../modules/context/models/review-envelope.ts";
import { modelErrorReason } from "../../../modules/decision/model-error.ts";
import type { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";
import { responseData, v1ModelError } from "../transport.ts";
import type { ClientResponse, OpenCodeClientLike } from "../types.ts";
import { reviewerDecision } from "./v1-review-decision.ts";
import {
  parseReviewerResponse,
  promptReviewer,
  type ReviewerPrompt,
  TEXT_MODE_RETRY_NOTE,
} from "./v1-review-prompt.ts";

/** One review's envelope, prompt request and attempt. */
interface ReviewTurn {
  envelope: ReviewEnvelope;
  request: ReviewerPrompt;
  attempt: ReviewAttempt;
}

/**
 * Text mode re-prompts once with `TEXT_MODE_RETRY_NOTE`. Structured mode is not
 * retried: V1 ignores `retryCount` and does not check the answer against the
 * schema. The retry goes through the same strict extractor and
 * `enforceDecision`, so it cannot approve anything the first parse would not;
 * an unparsed retry takes the `invalid-decision` escalation.
 */
export async function promptForDecision(
  client: OpenCodeClientLike,
  config: ReviewerConfig,
  { envelope, request, attempt }: ReviewTurn,
  recordReviewerMs: (envelope: ReviewEnvelope, ms: number) => void,
): Promise<ReviewExecutionResult> {
  const { outputFormat } = config;
  const first = await promptReviewer(client, config, request, attempt);
  // Record the elapsed time before `parseReviewerResponse` can throw, so an
  // invalid response still carries `reviewerMs` in the audit.
  recordReviewerMs(envelope, first.ms);
  const parsed = parseReviewerResponse(first.response, outputFormat);
  if (parsed) return reviewerDecision(parsed, request.sessionID, config);
  throwIfModelError(first.response);
  if (outputFormat !== "text")
    return reviewerDecision(undefined, request.sessionID, config);
  const retry = await promptReviewer(
    client,
    config,
    request,
    attempt,
    TEXT_MODE_RETRY_NOTE,
  );
  recordReviewerMs(envelope, first.ms + retry.ms);
  const retried = parseReviewerResponse(retry.response, outputFormat);
  if (retried) return reviewerDecision(retried, request.sessionID, config);
  throwIfModelError(retry.response);
  return reviewerDecision(undefined, request.sessionID, config);
}

function throwIfModelError(
  response: ClientResponse<Record<string, unknown>>,
): void {
  const message = v1ModelError(responseData(response, "session.prompt"));
  if (message !== undefined) throw new Error(modelErrorReason(message));
}
