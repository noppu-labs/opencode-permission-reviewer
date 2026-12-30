import type { Plugin } from "@opencode/plugin";
import type { OnHandoff } from "../../../kernel/review-handoff.ts";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import {
  type LiveKey,
  MODEL_BACKEND_KEYS,
  overlayLive,
} from "../../../modules/config/models/live-keys.ts";
import { splitModel } from "../../../modules/config/services/reviewer-model.ts";
import type { ReviewEnvelope } from "../../../modules/context/models/review-envelope.ts";
import {
  contextWindowTokens,
  modelLookupTimeoutMs,
  type ReviewerModelFacts,
} from "../../../modules/review/services/model-window.ts";
import type { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";
import type { ReviewOptions } from "../../../modules/reviewer/ports.ts";
import type { V2HostApi } from "./host-api.ts";
import { registerReviewerHooks } from "./v2-review-hooks.ts";
import {
  openReviewerLocation,
  type ReviewerLocation,
} from "./v2-review-location.ts";
import type { PendingGeneration } from "./v2-review-pending.ts";
import type { ModelCatalog } from "./v2-review-preflight.ts";
import { runV2Review, type V2ReviewRun } from "./v2-review-run.ts";
import { withAbort } from "./with-abort.ts";

type Context = Parameters<Plugin.Plugin["setup"]>[0];

/** OpenCode 2 adds the decision tool (1,153 characters of JSON on 2.0.22,
 *  2.2.5 and 2.7.0) and the tool text (78), rounded up to 1,500. */
const V2_ADDED_CHARS = 1_500;

/** The options of a V2 review: the config it runs under is always given, so a
 *  caller cannot leave a backend on its startup values by omission. */
export type V2ReviewOptions = ReviewOptions & {
  readonly config: ReviewerConfig;
};

/** Owns auxiliary sessions and host hooks, never operational permission replies. */
export class V2ReviewerBackend {
  private readonly sessions = new Map<string, PendingGeneration>();
  private readonly jobs = new Set<Promise<ReviewExecutionResult>>();
  private readonly locationAbort = new AbortController();
  private readonly run: V2ReviewRun;
  private readonly modelCatalogs = new WeakMap<
    ReviewAttempt,
    Promise<ModelCatalog>
  >();
  private locationPromise: Promise<ReviewerLocation> | undefined;
  private disposal?: Promise<void>;
  private closing = false;
  constructor(
    private readonly ctx: Context,
    config: ReviewerConfig,
    private readonly locationBase?: string,
    /** The live keys this backend reads from a review's config. */
    private readonly liveKeys: readonly LiveKey[] = MODEL_BACKEND_KEYS,
  ) {
    this.run = {
      config,
      sessions: this.sessions,
      location: (client: V2HostApi): Promise<ReviewerLocation> =>
        this.ensureLocation(client),
    };
  }

  owns(sessionID: string): boolean {
    return this.sessions.has(sessionID);
  }

  /** The startup model's context window from the isolated location, bounded by
   *  a small part of the review budget; a missing model or a failed lookup is
   *  no facts. */
  async modelFacts(
    client: V2HostApi,
    attempt: ReviewAttempt,
  ): Promise<ReviewerModelFacts | undefined> {
    const { providerID, modelID } = splitModel(this.run.config.model);
    const timeout = AbortSignal.timeout(modelLookupTimeoutMs(attempt));
    const signal = AbortSignal.any([attempt.signal, timeout]);
    try {
      const location = await withAbort(this.ensureLocation(client), signal);
      const request = client.model.list(
        { location: { directory: location.directory } },
        { signal: attempt.signal },
      );
      this.modelCatalogs.set(attempt, request);
      void request.then(
        () => {},
        () => {
          if (this.modelCatalogs.get(attempt) === request)
            this.modelCatalogs.delete(attempt);
        },
      );
      const catalog = await withAbort(request, signal);
      const model = catalog.data.find(
        (item) => item.providerID === providerID && item.id === modelID,
      );
      if (model === undefined) return undefined;
      const contextTokens = contextWindowTokens(
        model.limit.context,
        model.limit.input,
      );
      return contextTokens === undefined
        ? undefined
        : { contextTokens, addedChars: V2_ADDED_CHARS };
    } catch {
      return undefined;
    }
  }

  register(ctx: Context = this.ctx): Promise<() => Promise<void>> {
    return registerReviewerHooks(ctx, this.sessions);
  }

  review(
    envelope: ReviewEnvelope,
    attempt: ReviewAttempt,
    client: V2HostApi,
    _onHandoff: OnHandoff | undefined,
    options: V2ReviewOptions,
  ): Promise<ReviewExecutionResult> {
    if (this.closing) throw new Error("Reviewer backend is shutting down");
    if (this.sessions.size >= 64)
      throw new Error("Reviewer session cleanup capacity exhausted");
    const modelCatalog = this.modelCatalogs.get(attempt);
    this.modelCatalogs.delete(attempt);
    const run = {
      ...this.run,
      config: overlayLive(this.run.config, options.config, this.liveKeys),
      ...(modelCatalog === undefined ? {} : { modelCatalog }),
    };
    const job = runV2Review(run, envelope, attempt, client).finally(() =>
      this.jobs.delete(job),
    );
    this.jobs.add(job);
    return job;
  }

  async waitForIdle(): Promise<void> {
    await Promise.allSettled([...this.jobs]);
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.closing = true;
    this.locationAbort.abort(new Error("Reviewer backend is shutting down"));
    this.disposal = (async () => {
      await this.waitForIdle();
      const location = await this.locationPromise?.catch(() => undefined);
      // An uncertain session deletion must retain the guards in its cached location.
      if (!location || this.sessions.size > 0) return;
      try {
        await location.dispose();
      } finally {
        location.release();
      }
    })();
    return this.disposal;
  }

  private ensureLocation(client: V2HostApi): Promise<ReviewerLocation> {
    if (this.locationPromise) return this.locationPromise;
    const location = openReviewerLocation(
      client,
      {
        closing: (): boolean => this.closing,
        register: (ctx: Context): Promise<() => Promise<void>> =>
          this.register(ctx),
        signal: this.locationAbort.signal,
      },
      this.locationBase,
    );
    this.locationPromise = location;
    void location.catch(() => {
      if (this.locationPromise === location) this.locationPromise = undefined;
    });
    return location;
  }
}
