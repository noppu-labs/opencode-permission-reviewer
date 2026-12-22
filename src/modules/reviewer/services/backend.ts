import type { ReviewAttemptView } from "../../../kernel/review-attempt.ts";
import type { OnHandoff } from "../../../kernel/review-handoff.ts";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import {
  overlayLive,
  SYSTEM_ONE_BACKEND_KEYS,
} from "../../config/models/live-keys.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import type { ProviderCredentialResolver, ReviewOptions } from "../ports.ts";
import { askJev } from "./system-one-ask.ts";
import type { SystemOneInvoke } from "./system-one-invoker.ts";
import { type ReasoningEscalation, route } from "./system-one-route.ts";

type RecordReviewerMs = (envelope: ReviewEnvelope, ms: number) => void;

/** Calls Jev directly and hands its result to the reasoning reviewer at most
 *  once, when the hand-off decision says so. */
export class SystemOneReviewerBackend<
  Attempt extends ReviewAttemptView = ReviewAttemptView,
> {
  private readonly jobs = new Set<Promise<ReviewExecutionResult>>();

  constructor(
    private readonly config: ReviewerConfig,
    private readonly escalation?: ReasoningEscalation<Attempt>,
    private readonly escalationModel?: string,
    private readonly invoke?: SystemOneInvoke,
    private readonly recordReviewerMs?: RecordReviewerMs,
    private readonly resolveCredentials?: ProviderCredentialResolver,
  ) {}

  owns(): boolean {
    return false;
  }

  review(
    envelope: ReviewEnvelope,
    attempt: Attempt,
    escalation: ReasoningEscalation<Attempt> | undefined = this.escalation,
    onHandoff?: OnHandoff,
    {
      resolveCredentials = this.resolveCredentials,
      config: reviewConfig,
    }: ReviewOptions = {},
  ): Promise<ReviewExecutionResult> {
    const config = reviewConfig
      ? overlayLive(this.config, reviewConfig, SYSTEM_ONE_BACKEND_KEYS)
      : this.config;
    const job = this.runReview(
      config,
      envelope,
      attempt,
      escalation,
      onHandoff,
      resolveCredentials,
    ).finally(() => this.jobs.delete(job));
    this.jobs.add(job);
    return job;
  }

  async waitForIdle(): Promise<void> {
    await Promise.allSettled([...this.jobs]);
  }

  private async runReview(
    config: ReviewerConfig,
    envelope: ReviewEnvelope,
    attempt: Attempt,
    escalation: ReasoningEscalation<Attempt> | undefined,
    onHandoff: OnHandoff | undefined,
    resolveCredentials?: ProviderCredentialResolver,
  ): Promise<ReviewExecutionResult> {
    const started = performance.now();
    try {
      const jev = await askJev(config, this.invoke, envelope, attempt, {
        resolveCredentials,
      });
      return await route(
        config,
        this.escalationModel,
        jev,
        envelope,
        attempt,
        escalation,
        onHandoff,
      );
    } finally {
      const elapsed = performance.now() - started;
      envelope.timings = { ...envelope.timings, reviewerMs: elapsed };
      this.recordReviewerMs?.(envelope, elapsed);
    }
  }
}
