import { randomBytes } from "node:crypto";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { splitModel } from "../../../modules/config/services/reviewer-model.ts";
import type { ReviewEnvelope } from "../../../modules/context/models/review-envelope.ts";
import { applyEscalationDisposition } from "../../../modules/decision/escalation.ts";
import { formatFailureReason } from "../../../modules/decision/failure-reason.ts";
import { addNotComparedWarning } from "../../../modules/decision/whole-prompt.ts";
import {
  type ReviewAttempt,
  withChosenReviewer,
} from "../../../modules/review/services/review-attempt.ts";
import type { V2HostApi } from "./host-api.ts";
import { withinReviewerLimit } from "./reviewer-limit.ts";
import type { ModelCatalog } from "./v2-model-catalog.ts";
import { finishReviewSession } from "./v2-review-cleanup.ts";
import type { ReviewerLocation } from "./v2-review-location.ts";
import {
  type PendingGeneration,
  pendingGeneration,
} from "./v2-review-pending.ts";
import { assertReviewerLocation } from "./v2-review-preflight.ts";
import {
  createReviewSession,
  promptUntilDecided,
} from "./v2-review-session.ts";

/** What one V2 review needs from the backend that owns it. */
export interface V2ReviewRun {
  config: ReviewerConfig;
  sessions: Map<string, PendingGeneration>;
  location(client: V2HostApi): Promise<ReviewerLocation>;
  /** The model list the window lookup already asked for this review. */
  modelCatalog?: Promise<ModelCatalog>;
}

function reviewerFailure(
  sessionID: string,
  error: unknown,
  config: ReviewerConfig,
): ReviewExecutionResult {
  return applyEscalationDisposition(
    {
      kind: "escalate",
      reason: formatFailureReason("reviewer session call", error),
      reviewSessionID: sessionID,
      decisionSource: "failure-safe",
    },
    config,
    "reviewer-failure",
  );
}

export async function runV2Review(
  run: V2ReviewRun,
  envelope: ReviewEnvelope,
  attempt: ReviewAttempt,
  client: V2HostApi,
): Promise<ReviewExecutionResult> {
  const { config, sessions } = run;
  const { providerID, modelID } = splitModel(config.model);
  const id = `ses_${randomBytes(16).toString("hex")}`;
  let createIssued = false;
  let reviewConfig = config;
  let result: ReviewExecutionResult;
  try {
    const { directory } = await attempt.wait(run.location(client));
    const pending = await withinReviewerLimit(
      attempt,
      config.timeoutMs,
      async (signal) => {
        const { variant } = await assertReviewerLocation(
          client,
          directory,
          attempt,
          { providerID, modelID },
          config,
          signal,
          run.modelCatalog,
        );
        reviewConfig = withChosenReviewer(config, attempt);
        const pending = pendingGeneration(envelope, attempt, reviewConfig);
        sessions.set(id, pending);
        createIssued = true;
        await createReviewSession(
          client,
          {
            id,
            directory,
            providerID,
            modelID,
            structured: pending.structured,
            variant,
          },
          attempt,
          signal,
        );
        return pending;
      },
    );
    result = await promptUntilDecided(client, id, pending, reviewConfig, {
      directory,
      model: config.model,
      onNotCompared: () => addNotComparedWarning(envelope),
    });
  } catch (error) {
    result = reviewerFailure(id, error, config);
  }
  try {
    await finishReviewSession(client, sessions, id, {
      createIssued,
      config: reviewConfig,
    });
  } catch (error) {
    if (result.kind === "deny") return result;
    const cleanup = reviewerFailure(id, error, config);
    return result.kind === "escalate"
      ? {
          ...cleanup,
          reason: `${cleanup.reason} Before that: ${result.reason}`,
        }
      : cleanup;
  }
  return result;
}
