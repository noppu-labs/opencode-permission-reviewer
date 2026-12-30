import type { ReviewDecision } from "../../../kernel/review-decision.ts";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { enforceDecision } from "../../../modules/decision/decision-gates.ts";
import { applyEscalationDisposition } from "../../../modules/decision/escalation.ts";
import { requireWholePrompt } from "../../../modules/decision/whole-prompt.ts";
import type { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";
import type { V2HostApi } from "./host-api.ts";
import { withinReviewerLimit } from "./reviewer-limit.ts";
import { lookupModelPackage } from "./v2-model-catalog.ts";
import { type PendingGeneration, TOOL } from "./v2-review-pending.ts";
import { readReviewerResponse } from "./v2-review-response.ts";

/** The review session to create: its ID, isolated location and model. */
interface ReviewSessionRequest {
  id: string;
  directory: string;
  providerID: string;
  modelID: string;
  structured: boolean;
  variant: string | undefined;
}

/** Create the review session denying every tool but the decision tool. */
export async function createReviewSession(
  client: V2HostApi,
  {
    id,
    directory,
    providerID,
    modelID,
    structured,
    variant,
  }: ReviewSessionRequest,
  attempt: ReviewAttempt,
  signal: AbortSignal,
): Promise<void> {
  const created = await attempt.wait(
    client.session.create(
      {
        id,
        title: "Permission review",
        location: { directory },
        model: {
          id: modelID,
          providerID,
          ...(variant ? { variant } : {}),
        },
        permissions: [
          { action: "*", resource: "*", effect: "deny" },
          ...(structured
            ? [{ action: TOOL, resource: "*", effect: "allow" as const }]
            : []),
        ],
      },
      { signal },
    ),
  );
  if (created.id !== id || created.location.directory !== directory)
    throw new Error(
      "Reviewer session identity or isolation location does not match",
    );
}

function reviewerResult(
  decision: ReviewDecision,
  sessionID: string,
  config: ReviewerConfig,
): ReviewExecutionResult {
  return {
    ...enforceDecision(decision, config),
    reviewSessionID: sessionID,
    decisionSource: "llm-reviewer",
  };
}

function onlyCapturedDenial(
  pending: PendingGeneration,
): ReviewDecision | undefined {
  const [only] = pending.results;
  return pending.results.length === 1 && only?.outcome === "deny"
    ? only
    : undefined;
}

function capturedDenialOrError(
  pending: PendingGeneration,
  sessionID: string,
  config: ReviewerConfig,
  error: unknown,
): ReviewExecutionResult {
  // A denial stands although its turn did not end; an allow needs a finished turn.
  const denial = onlyCapturedDenial(pending);
  if (denial !== undefined) return reviewerResult(denial, sessionID, config);
  throw error;
}

/** What the whole-prompt check needs beyond the decision: the location, the
 *  model that was asked and how to record an uncompared count. */
interface Plan {
  directory: string;
  model: string;
  onNotCompared: () => void;
}

/**
 * Prompt the review session until it returns one valid decision: three tries
 * for structured output, two for text, each after the previous answer was
 * invalid and with a correction appended. An ambiguous answer is never retried.
 */
export async function promptUntilDecided(
  client: V2HostApi,
  sessionID: string,
  pending: PendingGeneration,
  config: ReviewerConfig,
  plan: Plan,
): Promise<ReviewExecutionResult> {
  const { attempt } = pending;
  const tries = pending.structured ? 3 : 2;
  for (let index = 0; index < tries; index++) {
    pending.results = [];
    // biome-ignore lint/performance/noAwaitInLoops: re-prompts the same exclusively owned reviewer session only after the previous answer was invalid, appending a correction to the prompt; prompts on one session must not overlap
    const response = await withinReviewerLimit(
      attempt,
      config.timeoutMs,
      async (signal) => {
        const admitted = await attempt.wait(
          client.session.prompt(
            { sessionID, text: pending.prompt },
            { signal },
          ),
        );
        await attempt.wait(client.session.wait({ sessionID }, { signal }));
        if (!attempt.active()) throw new Error("Review no longer active");
        const messages = await attempt.wait(
          client.session.context({ sessionID }, { signal }),
        );
        return readReviewerResponse(messages, admitted.id, pending);
      },
    ).catch((error: unknown) =>
      capturedDenialOrError(pending, sessionID, config, error),
    );
    if ("kind" in response) return response;
    const denial = onlyCapturedDenial(pending);
    if (denial !== undefined) return reviewerResult(denial, sessionID, config);
    const { ambiguous, parsed, failure, tokens } = response;
    if (ambiguous) break;
    if (parsed)
      return requireWholePrompt(
        reviewerResult(parsed, sessionID, config),
        pending.countedChars,
        tokens,
        config,
        sessionID,
        () => lookupModelPackage(client, attempt, plan.model, plan.directory),
        plan.onNotCompared,
      );
    if (failure !== undefined) throw new Error(failure);
    pending.prompt +=
      "\nThe prior response was invalid. Return exactly one valid decision using the requested format.";
  }
  return applyEscalationDisposition(
    {
      kind: "escalate",
      reason: "Reviewer returned missing, invalid, or ambiguous output.",
      reviewSessionID: sessionID,
      decisionSource: "failure-safe",
    },
    config,
    "invalid-decision",
  );
}
