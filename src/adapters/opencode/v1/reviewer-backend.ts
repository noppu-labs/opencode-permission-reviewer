import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import {
  type ReviewerConfig,
  SESSION_MODEL,
} from "../../../kernel/reviewer-config.ts";
import { splitModel } from "../../../modules/config/services/reviewer-model.ts";
import type { ReviewEnvelope } from "../../../modules/context/models/review-envelope.ts";
import { CHARS_PER_TOKEN } from "../../../modules/context/services/window-budget.ts";
import {
  contextWindowTokens,
  modelLookupTimeoutMs,
  type ReviewerModelFacts,
} from "../../../modules/review/services/model-window.ts";
import {
  type ReviewAttempt,
  withChosenReviewer,
} from "../../../modules/review/services/review-attempt.ts";
import { isRecord } from "../../../utils/is-record.ts";
import type { Logger } from "../../../utils/logger.ts";
import { withTimeout } from "../../../utils/with-timeout.ts";
import type { RuntimeContext } from "../types.ts";
import { IsolatedReviewerDirectory } from "./v1-isolated-directory.ts";
import type { V1ReviewRun } from "./v1-review-lifecycle.ts";
import { runV1Review } from "./v1-review-run.ts";

/** OpenCode 1.19.6 adds its default system text (9,860 characters) and the
 *  decision tool (2,163), measured at 2,600 tokens. The other 400 are for the
 *  user's own OpenCode instructions. Some model IDs, such as those with
 *  "gemini-", get a longer text. */
const V1_ADDED_CHARS: number = 3_000 * CHARS_PER_TOKEN;

function factsFrom(
  data: unknown,
  providerID: string,
  modelID: string,
): ReviewerModelFacts | undefined {
  if (!isRecord(data) || !Array.isArray(data.providers)) return undefined;
  const provider = data.providers.find(
    (entry) => isRecord(entry) && entry.id === providerID,
  );
  if (!isRecord(provider) || !isRecord(provider.models))
    return { listed: false };
  const model = provider.models[modelID];
  if (!isRecord(model)) return { listed: false };
  const limit = isRecord(model.limit) ? model.limit : undefined;
  const contextTokens = contextWindowTokens(limit?.context, limit?.input);
  const capabilities = isRecord(model.capabilities)
    ? model.capabilities
    : undefined;
  const tools =
    typeof capabilities?.toolcall === "boolean"
      ? capabilities.toolcall
      : undefined;
  const variants = isRecord(model.variants)
    ? Object.keys(model.variants)
    : undefined;
  return {
    listed: true,
    ...(contextTokens === undefined ? {} : { contextTokens }),
    addedChars: V1_ADDED_CHARS,
    ...(tools === undefined ? {} : { tools }),
    ...(variants === undefined ? {} : { variants }),
  };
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

  async modelFacts(
    attempt: ReviewAttempt,
    model: string,
  ): Promise<ReviewerModelFacts | undefined> {
    const config = this.run.ctx.client.config;
    const providers = config?.providers;
    if (config === undefined || typeof providers !== "function")
      return undefined;
    const { providerID, modelID } = splitModel(model);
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
      return factsFrom(response.data, providerID, modelID);
    } catch {
      return undefined;
    }
  }

  review(
    envelope: ReviewEnvelope,
    attempt: ReviewAttempt,
  ): Promise<ReviewExecutionResult> {
    const config =
      this.run.config.model === SESSION_MODEL
        ? withChosenReviewer(this.run.config, attempt)
        : this.run.config;
    const run = config === this.run.config ? this.run : { ...this.run, config };
    const job = runV1Review(run, envelope, attempt).finally(() =>
      this.jobs.delete(job),
    );
    this.jobs.add(job);
    return job;
  }

  async waitForIdle(): Promise<void> {
    await Promise.allSettled([...this.jobs]);
  }
}
