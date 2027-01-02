import type { Plugin } from "@opencode/plugin";
import type { OnHandoff } from "../../../kernel/review-handoff.ts";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import {
  ESCALATION_BACKEND_KEYS,
  overlayLive,
} from "../../../modules/config/models/live-keys.ts";
import {
  isSystemOneReviewerModel,
  systemOneProviderFor,
} from "../../../modules/config/services/reviewer-model.ts";
import type { ReviewEnvelope } from "../../../modules/context/models/review-envelope.ts";
import type { ReviewerModelFacts } from "../../../modules/review/services/model-window.ts";
import type { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";
import { reviewWithinWindow } from "../../../modules/review/services/second-reviewer-window.ts";
import { SystemOneReviewerBackend } from "../../../modules/reviewer/services/backend.ts";
import type { V2HostApi } from "./host-api.ts";
import { V2ReviewerBackend, type V2ReviewOptions } from "./reviewer-backend.ts";
import {
  createV2ProviderCredentials,
  type V2ProviderCredentials,
} from "./v2-provider-credentials.ts";

type Context = Parameters<Plugin.Plugin["setup"]>[0];

export interface V2ReviewBackend {
  owns(sessionID: string): boolean;
  modelFacts?(
    client: V2HostApi,
    attempt: ReviewAttempt,
    model: string,
  ): Promise<ReviewerModelFacts | undefined>;
  review(
    envelope: ReviewEnvelope,
    attempt: ReviewAttempt,
    client: V2HostApi,
    onHandoff: OnHandoff | undefined,
    options: V2ReviewOptions,
  ): Promise<ReviewExecutionResult>;
  waitForIdle(): Promise<void>;
  dispose(): Promise<void>;
}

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

/** Host lookups for a generic provider only; nothing is opened until one runs. */
function providerCredentials(
  config: ReviewerConfig,
  locationBase: string | undefined,
): V2ProviderCredentials | undefined {
  const resolved = systemOneProviderFor(config.model, config.systemOneProvider);
  return resolved?.provider.generic
    ? createV2ProviderCredentials({ locationBase })
    : undefined;
}

export function createV2ReviewerBackend(
  context: Context,
  config: ReviewerConfig,
  locationBase?: string,
): V2ReviewBackend {
  if (!isSystemOneReviewerModel(config.model, config.systemOneProvider))
    return new V2ReviewerBackend(context, config, locationBase);
  const secondaryConfig = escalationConfig(config);
  const secondary = secondaryConfig
    ? new V2ReviewerBackend(
        context,
        secondaryConfig,
        locationBase,
        ESCALATION_BACKEND_KEYS,
      )
    : undefined;
  const primary = new SystemOneReviewerBackend<ReviewAttempt>(
    config,
    undefined,
    secondaryConfig?.model,
  );
  const credentials = providerCredentials(config, locationBase);
  return {
    owns: (sessionID: string) => secondary?.owns(sessionID) ?? false,
    review: (
      envelope: ReviewEnvelope,
      attempt: ReviewAttempt,
      client: V2HostApi,
      onHandoff: OnHandoff | undefined,
      options: V2ReviewOptions,
    ) =>
      primary.review(
        envelope,
        attempt,
        secondary && secondaryConfig
          ? (value: ReviewEnvelope, current: ReviewAttempt) => {
              const liveConfig = overlayLive(
                secondaryConfig,
                options.config,
                ESCALATION_BACKEND_KEYS,
              );
              return reviewWithinWindow(
                value,
                liveConfig,
                () =>
                  secondary.modelFacts(client, current, secondaryConfig.model),
                () =>
                  secondary.review(value, current, client, undefined, {
                    config: options.config,
                  }),
              );
            }
          : undefined,
        onHandoff,
        {
          config: options.config,
          ...(credentials
            ? { resolveCredentials: credentials.resolver(client) }
            : {}),
        },
      ),
    waitForIdle: async () => {
      await Promise.all([primary.waitForIdle(), secondary?.waitForIdle()]);
    },
    dispose: async () => {
      const settled = await Promise.allSettled([
        primary.waitForIdle(),
        secondary?.dispose(),
      ]);
      // After the reviews finish, so a lookup in flight is not cut off, and
      // even when the secondary failed to dispose.
      await credentials?.dispose();
      const failed = settled.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    },
  };
}
