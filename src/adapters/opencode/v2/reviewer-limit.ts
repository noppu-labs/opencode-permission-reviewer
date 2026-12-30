import { REVIEW_TIMEOUT } from "../../../modules/config/models/config-knobs.ts";
import type { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";

const BUDGET_RESERVE_MS = 1_000;

/**
 * Bound one reviewer phase by `timeoutMs`, or by the remaining budget less
 * `BUDGET_RESERVE_MS` so the session can still be closed before the budget
 * ends. Each try calls it separately to give every answer its own limit.
 */
export async function withinReviewerLimit<T>(
  attempt: ReviewAttempt,
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const left = Math.max(0, attempt.remainingMs() - BUDGET_RESERVE_MS);
  const limit = Math.min(timeoutMs, left);
  const timeout = AbortSignal.timeout(limit);
  try {
    return await work(AbortSignal.any([attempt.signal, timeout]));
  } catch (error) {
    if (!timeout.aborted || attempt.signal.aborted) throw error;
    throw new Error(
      limit < timeoutMs
        ? `Reviewer timed out after ${limit} ms, all that reviewBudgetMs left`
        : `Reviewer timed out after ${limit} ms (timeoutMs; the maximum is ${REVIEW_TIMEOUT.timeoutMs[1]})`,
    );
  }
}
