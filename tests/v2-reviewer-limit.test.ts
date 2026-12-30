import { expect, test } from "bun:test";
import { withinReviewerLimit } from "../src/adapters/opencode/v2/reviewer-limit.ts";
import { formatFailureReason } from "../src/modules/decision/failure-reason.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import { failureKind } from "../src/modules/status/models/failure-kind.ts";

const untilAborted = (signal: AbortSignal): Promise<never> =>
  new Promise<never>((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    else
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
  });

test("names timeoutMs when it ends the work", async () => {
  const attempt = new ReviewAttempt("generation", 60_000);
  try {
    const error = await withinReviewerLimit(attempt, 20, untilAborted).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "Reviewer timed out after 20 ms (timeoutMs; the maximum is 600000)",
    );
    expect(
      failureKind(formatFailureReason("reviewer session call", error)),
    ).toBe("timeout");
  } finally {
    attempt.close("finished");
  }
});

test("ends one second before the budget", async () => {
  const attempt = new ReviewAttempt("generation", 1_050, () => 0);
  try {
    const error = await withinReviewerLimit(attempt, 30_000, untilAborted).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "Reviewer timed out after 50 ms, all that reviewBudgetMs left",
    );
    expect(attempt.active()).toBe(true);
  } finally {
    attempt.close("finished");
  }
});

test("a cancelled review keeps its own reason", async () => {
  const attempt = new ReviewAttempt("generation", 60_000);
  try {
    const error = await withinReviewerLimit(
      attempt,
      10,
      async (signal): Promise<never> => {
        attempt.close("cancelled");
        await new Promise((resolve) => setTimeout(resolve, 40));
        throw signal.reason;
      },
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Review cancelled");
  } finally {
    attempt.close("finished");
  }
});

test("starts no work when the budget has no time left", async () => {
  const attempt = new ReviewAttempt("generation", 900, () => 0);
  let called = false;
  try {
    const error = await withinReviewerLimit(attempt, 30_000, async () => {
      called = true;
      return undefined;
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(called).toBe(false);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "Reviewer timed out after 0 ms, all that reviewBudgetMs left",
    );
    expect(attempt.active()).toBe(true);
  } finally {
    attempt.close("finished");
  }
});

test("a cancelled review throws its reason before any work starts", async () => {
  const attempt = new ReviewAttempt("generation", 900, () => 0);
  attempt.close("cancelled");
  try {
    let called = false;
    const error = await withinReviewerLimit(attempt, 30_000, async () => {
      called = true;
      return undefined;
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(called).toBe(false);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Review cancelled");
  } finally {
    attempt.close("finished");
  }
});

test("an error of the work passes through", async () => {
  const attempt = new ReviewAttempt("generation", 60_000);
  const failure = new Error("work failed");
  try {
    const caught = await withinReviewerLimit(attempt, 30_000, () =>
      Promise.reject(failure),
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(caught).toBe(failure);
  } finally {
    attempt.close("finished");
  }
});
