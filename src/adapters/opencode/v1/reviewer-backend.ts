import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { splitModel } from "../../../modules/config/services/reviewer-model.ts";
import type { ReviewEnvelope } from "../../../modules/context/models/review-envelope.ts";
import { CHARS_PER_TOKEN } from "../../../modules/context/services/window-budget.ts";
import {
  contextWindowTokens,
  modelLookupTimeoutMs,
  type ReviewerModelFacts,
} from "../../../modules/review/services/model-window.ts";
import type { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";
import { isRecord } from "../../../utils/is-record.ts";
import type { Logger } from "../../../utils/logger.ts";
import { withTimeout } from "../../../utils/with-timeout.ts";
import type { RuntimeContext } from "../types.ts";
import { IsolatedReviewerDirectory } from "./v1-isolated-directory.ts";
import type { V1ReviewRun } from "./v1-review-lifecycle.ts";
import { runV1Review } from "./v1-review-run.ts";

/** On OpenCode 1.19.6 its own system text (9,860 characters) and the
 *  decision tool (2,163) measured 2,600 tokens; the other 400 are for the
 *  user's own OpenCode instructions. */
const V1_ADDED_CHARS: number = 3_000 * CHARS_PER_TOKEN;

function contextLimitFrom(
  data: unknown,
  providerID: string,
  modelID: string,
): ReviewerModelFacts | undefined {
  if (!isRecord(data) || !Array.isArray(data.providers)) return undefined;
  const provider = data.providers.find(
    (entry) => isRecord(entry) && entry.id === providerID,
  );
  if (!isRecord(provider) || !isRecord(provider.models)) return undefined;
  const model = provider.models[modelID];
  if (!isRecord(model) || !isRecord(model.limit)) return undefined;
  const contextTokens = contextWindowTokens(
    model.limit.context,
    model.limit.input,
  );
  return contextTokens === undefined
    ? undefined
    : { contextTokens, addedChars: V1_ADDED_CHARS };
}

/** Owns isolated reviewer sessions, model calls, and their bounded cleanup. */
export class V1ReviewerBackend {
  private readonly reviewerSessions = new Set<string>();
  private readonly jobs = new Set<Promise<ReviewExecutionResult>>();
  private readonly run: V1ReviewRun;
  constructor(
    ctx: RuntimeContext,
    config: ReviewerConfig,
    private readonly log: Logger,
    private readonly recordReviewerMs: (
      envelope: ReviewEnvelope,
      ms: number,
    ) => void,
  ) {
    this.run = {
      ctx,
      config,
      isolatedDirectory: new IsolatedReviewerDirectory(
        ctx,
        (message, details) => this.log(message, details),
      ),
      sessions: this.reviewerSessions,
      metadataCallTimeoutMs: Math.min(config.timeoutMs, 10_000),
      recordReviewerMs: (envelope: ReviewEnvelope, ms: number): void =>
        this.recordReviewerMs(envelope, ms),
    };
  }

  owns(sessionID: string): boolean {
    return this.reviewerSessions.has(sessionID);
  }

  /** The startup model's context window from the host's provider list at the
   *  isolated directory; a missing surface, model or failed call is no facts. */
  async modelFacts(
    attempt: ReviewAttempt,
  ): Promise<ReviewerModelFacts | undefined> {
    const config = this.run.ctx.client.config;
    const providers = config?.providers;
    if (config === undefined || typeof providers !== "function")
      return undefined;
    const { providerID, modelID } = splitModel(this.run.config.model);
    try {
      const directory = await attempt.wait(
        this.run.isolatedDirectory.resolve(),
      );
      if (directory === undefined) return undefined;
      const timeoutMs = modelLookupTimeoutMs(
        attempt,
        this.run.metadataCallTimeoutMs,
      );
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = AbortSignal.any([attempt.signal, timeout]);
      const response = await attempt.wait(
        withTimeout(
          providers.call(config, { query: { directory }, signal }),
          timeoutMs,
        ),
      );
      return contextLimitFrom(response.data, providerID, modelID);
    } catch {
      return undefined;
    }
  }

  review(
    envelope: ReviewEnvelope,
    attempt: ReviewAttempt,
  ): Promise<ReviewExecutionResult> {
    const job = runV1Review(this.run, envelope, attempt).finally(() =>
      this.jobs.delete(job),
    );
    this.jobs.add(job);
    return job;
  }

  async waitForIdle(): Promise<void> {
    await Promise.allSettled([...this.jobs]);
  }
}
