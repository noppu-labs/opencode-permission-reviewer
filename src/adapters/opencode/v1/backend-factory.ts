import type { OnHandoff } from "../../../kernel/review-handoff.ts";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import {
  isSystemOneReviewerModel,
  systemOneProviderFor,
} from "../../../modules/config/services/reviewer-model.ts";
import type { ReviewEnvelope } from "../../../modules/context/models/review-envelope.ts";
import type { ReviewerBackend } from "../../../modules/review/ports.ts";
import type { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";
import { reviewWithinWindow } from "../../../modules/review/services/second-reviewer-window.ts";
import type { ProviderCredentialResolver } from "../../../modules/reviewer/ports.ts";
import { SystemOneReviewerBackend } from "../../../modules/reviewer/services/backend.ts";
import type { Logger } from "../../../utils/logger.ts";
import type { RuntimeContext } from "../types.ts";
import { V1ReviewerBackend } from "./reviewer-backend.ts";
import { IsolatedReviewerDirectory } from "./v1-isolated-directory.ts";
import { createV1ProviderCredentialResolver } from "./v1-provider-credentials.ts";

function escalationConfig(config: ReviewerConfig): ReviewerConfig | undefined {
  const escalation = config.escalationReviewer;
  if (!escalation) return;
  const base = { ...config };
  delete base.escalationReviewer;
  return {
    ...base,
    ...escalation,
  };
}

/** The host lookup for a generic provider, made at the reviewer's isolated
 *  directory only. Built-in providers take their keys from the environment. */
function credentialResolver(
  ctx: RuntimeContext,
  config: ReviewerConfig,
  log: Logger,
): ProviderCredentialResolver | undefined {
  const resolved = systemOneProviderFor(config.model, config.systemOneProvider);
  if (!resolved?.provider.generic) return undefined;
  const directory = new IsolatedReviewerDirectory(ctx, log);
  return createV1ProviderCredentialResolver({
    client: ctx.client,
    isolatedDirectory: () => directory.resolve(),
    timeoutMs: Math.min(config.timeoutMs, 10_000),
  });
}

export function createV1ReviewerBackend(
  ctx: RuntimeContext,
  config: ReviewerConfig,
  log: Logger,
  recordReviewerMs: (envelope: ReviewEnvelope, ms: number) => void,
): ReviewerBackend {
  if (!isSystemOneReviewerModel(config.model, config.systemOneProvider)) {
    return new V1ReviewerBackend(ctx, config, log, recordReviewerMs);
  }
  const secondaryConfig = escalationConfig(config);
  const secondary = secondaryConfig
    ? new V1ReviewerBackend(ctx, secondaryConfig, log, recordReviewerMs)
    : undefined;
  const primary = new SystemOneReviewerBackend(
    config,
    secondary && secondaryConfig
      ? (
          envelope: ReviewEnvelope,
          attempt: ReviewAttempt,
        ): Promise<ReviewExecutionResult> =>
          reviewWithinWindow(
            envelope,
            secondaryConfig,
            () => secondary.modelFacts(attempt, secondaryConfig.model),
            () => secondary.review(envelope, attempt),
          )
      : undefined,
    secondaryConfig?.model,
    undefined,
    recordReviewerMs,
    credentialResolver(ctx, config, log),
  );
  return {
    owns: (sessionID: string) => secondary?.owns(sessionID) ?? false,
    review: (
      envelope: ReviewEnvelope,
      attempt: ReviewAttempt,
      onHandoff?: OnHandoff,
    ) => primary.review(envelope, attempt, undefined, onHandoff),
    waitForIdle: async () => {
      await Promise.all([primary.waitForIdle(), secondary?.waitForIdle()]);
    },
  };
}
