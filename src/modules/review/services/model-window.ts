import type { ReviewAttemptView } from "../../../kernel/review-attempt.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import {
  fitToWindow,
  markTranscriptShortened,
} from "../../context/services/window-budget.ts";

/** What the host knows about the reviewer model's context window. */
export interface ReviewerModelFacts {
  contextTokens?: number;
  /** Characters the host adds to every request. */
  addedChars: number;
}

const MAX_LOOKUP_MS = 10_000;

/** The time a window lookup may take, a tenth of the budget left, as a whole
 *  number because Node's `AbortSignal.timeout` rejects fractions. */
export function modelLookupTimeoutMs(
  attempt: Pick<ReviewAttemptView, "remainingMs">,
  cap = MAX_LOOKUP_MS,
): number {
  return Math.max(
    1,
    Math.floor(Math.min(MAX_LOOKUP_MS, attempt.remainingMs() / 10, cap)),
  );
}

/** The smaller of a model's context and input limit, ignoring every value
 *  that is not a finite number above zero. */
export function contextWindowTokens(
  context: unknown,
  input: unknown,
): number | undefined {
  const values: number[] = [];
  for (const value of [context, input]) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0)
      values.push(value);
  }
  return values.length === 0 ? undefined : Math.min(...values);
}

/** Look up the model's window and fit the envelope's transcript to it. A
 *  failed or missing lookup leaves the review unchanged; a refusal text means
 *  the model must not be called. */
export async function fitReviewToWindow(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  facts: () => Promise<ReviewerModelFacts | undefined>,
): Promise<string | undefined> {
  let found: ReviewerModelFacts | undefined;
  try {
    found = await facts();
  } catch {
    found = undefined;
  }
  const fit = fitToWindow(
    envelope,
    config,
    found?.contextTokens,
    found?.addedChars ?? 0,
  );
  if ("refusal" in fit) return fit.refusal;
  if (fit.transcript !== undefined) {
    envelope.transcript = fit.transcript;
    markTranscriptShortened(envelope);
  }
  return undefined;
}
