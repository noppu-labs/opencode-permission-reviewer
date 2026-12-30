import type { ReviewDecision } from "../../../kernel/review-decision.ts";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../../../modules/context/models/review-envelope.ts";
import { REVIEWER_SYSTEM_PROMPT } from "../../../modules/context/services/prompt/policy.ts";
import { modelErrorReason } from "../../../modules/decision/model-error.ts";
import {
  addNotComparedWarning,
  countChars,
  requireWholePrompt,
} from "../../../modules/decision/whole-prompt.ts";
import { modelLookupTimeoutMs } from "../../../modules/review/services/model-window.ts";
import type { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { withTimeout } from "../../../utils/with-timeout.ts";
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

function promptChars(request: ReviewerPrompt): number {
  return countChars(REVIEWER_SYSTEM_PROMPT) + countChars(request.prompt);
}

function responseTokens(
  response: ClientResponse<Record<string, unknown>>,
): unknown {
  const info = responseData(response, "session.prompt").info;
  return isRecord(info) ? info.tokens : undefined;
}

type ProviderModel =
  { listed: false } | { listed: true; model: Record<string, unknown> };

/** Finds the model under its provider in the host's provider list. */
export function findProviderModel(
  data: unknown,
  providerID: string,
  modelID: string,
): ProviderModel | undefined {
  if (!isRecord(data) || !Array.isArray(data.providers)) return undefined;
  const provider = data.providers.find(
    (entry) => isRecord(entry) && entry.id === providerID,
  );
  if (!isRecord(provider) || !isRecord(provider.models))
    return { listed: false };
  const model = provider.models[modelID];
  return isRecord(model) ? { listed: true, model } : { listed: false };
}

function packageFromProviders(
  data: unknown,
  providerID: string,
  modelID: string,
): string | undefined {
  const found = findProviderModel(data, providerID, modelID);
  if (found === undefined || !found.listed || !isRecord(found.model.api))
    return undefined;
  const npm = found.model.api.npm;
  return typeof npm === "string" && npm.trim() !== "" ? npm : undefined;
}

/** The package of the model that ran the review, bounded by its own limit and
 *  the review's remaining time. Any failure answers undefined. */
async function lookupModelPackage(
  client: OpenCodeClientLike,
  attempt: ReviewAttempt,
  model: { providerID: string; modelID: string },
  directory: string,
  timeoutCap: number,
): Promise<string | undefined> {
  const config = client.config;
  const providers = config?.providers;
  if (typeof providers !== "function") return undefined;
  const timeoutMs = modelLookupTimeoutMs(attempt, timeoutCap);
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([attempt.signal, timeout]);
  try {
    const response = await attempt.wait(
      withTimeout(
        providers.call(config, { query: { directory }, signal }),
        timeoutMs,
      ),
    );
    return packageFromProviders(response.data, model.providerID, model.modelID);
  } catch {
    return undefined;
  }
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
  const settle = (
    parsed: ReviewDecision,
    countedChars: number,
    tokens: unknown,
  ): Promise<ReviewExecutionResult> =>
    requireWholePrompt(
      reviewerDecision(parsed, request.sessionID, config),
      countedChars,
      tokens,
      config,
      request.sessionID,
      () =>
        lookupModelPackage(
          client,
          attempt,
          request.model,
          request.directory,
          Math.min(config.timeoutMs, 10_000),
        ),
      () => addNotComparedWarning(envelope),
    );
  const first = await promptReviewer(client, config, request, attempt);
  // Record the elapsed time before `parseReviewerResponse` can throw, so an
  // invalid response still carries `reviewerMs` in the audit.
  recordReviewerMs(envelope, first.ms);
  const parsed = parseReviewerResponse(first.response, outputFormat);
  if (parsed)
    return settle(parsed, promptChars(request), responseTokens(first.response));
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
  if (retried)
    return settle(
      retried,
      promptChars(request) + countChars(TEXT_MODE_RETRY_NOTE),
      responseTokens(retry.response),
    );
  throwIfModelError(retry.response);
  return reviewerDecision(undefined, request.sessionID, config);
}

function throwIfModelError(
  response: ClientResponse<Record<string, unknown>>,
): void {
  const message = v1ModelError(responseData(response, "session.prompt"));
  if (message !== undefined) throw new Error(modelErrorReason(message));
}
