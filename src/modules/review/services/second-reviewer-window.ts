import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import { fitReviewToWindow, type ReviewerModelFacts } from "./model-window.ts";
import { refusalEscalation } from "./review-refusal.ts";

/** Fits the request to the second reviewer's window, or asks or denies without calling it. */
export async function reviewWithinWindow(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  facts: () => Promise<ReviewerModelFacts | undefined>,
  review: () => Promise<ReviewExecutionResult>,
): Promise<ReviewExecutionResult> {
  const refusal = await fitReviewToWindow(envelope, config, facts);
  return refusal === undefined ? review() : refusalEscalation(refusal, config);
}
