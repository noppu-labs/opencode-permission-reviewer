import type { ReviewAttemptView } from "../../../kernel/review-attempt.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import {
  fitToWindow,
  markTranscriptShortened,
} from "../../context/services/window-budget.ts";

export type ReviewerModelFacts =
  | { listed: false }
  | {
      listed: true;
      contextTokens?: number;
      /** Characters the host adds to every request. */
      addedChars: number;
      tools?: boolean;
      variants?: readonly string[];
    };

export type ModelLookup<M> =
  { readonly listed: false } | { readonly listed: true; readonly model: M };

const MAX_LOOKUP_MS = 10_000;

/** A whole number, because Node's `AbortSignal.timeout` rejects fractions. */
export function modelLookupTimeoutMs(
  attempt: Pick<ReviewAttemptView, "remainingMs">,
  cap = MAX_LOOKUP_MS,
): number {
  return Math.max(
    1,
    Math.floor(Math.min(MAX_LOOKUP_MS, attempt.remainingMs() / 10, cap)),
  );
}

/** OpenCode reports a context limit it does not know as 0, so only values
 *  above zero count. */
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

/** Shortens `envelope.transcript` in place. A failed or missing lookup changes
 *  nothing; a returned text means the model must not be called. */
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
  const listed = found?.listed === true ? found : undefined;
  const fit = fitToWindow(
    envelope,
    config,
    listed?.contextTokens,
    listed?.addedChars ?? 0,
  );
  if ("refusal" in fit) return fit.refusal;
  if (fit.transcript !== undefined) {
    envelope.transcript = fit.transcript;
    envelope.transcriptMarks = fit.transcriptMarks;
    markTranscriptShortened(envelope);
  }
  return undefined;
}
