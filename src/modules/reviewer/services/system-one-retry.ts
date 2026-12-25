// Retries for one System One call: which failures are tried again, the pauses,
// the time limits, and the loop itself.

import { setTimeout as sleep } from "node:timers/promises";
import {
  APIConnectionError,
  APIError,
  APIUserAbortError,
  RateLimitError,
} from "@typesafe-ai/sdk";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { HANDOFF_BUDGET_FLOOR_MS } from "../../config/services/system-one-routing.ts";
import { boundedSignal } from "./system-one-bound.ts";
import { RedirectNotFollowed } from "./system-one-endpoint.ts";

const RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504, 529]);
const RETRY_PAUSES_MS = [500, 1000, 2000];
const BACKOFF_JITTER = 0.25;
/** A server that asks for a longer pause ends the call with its own error. */
const LONGEST_PAUSE_MS = 10_000;
/** No retry starts later than this after the call began. */
const LAST_START_MS = 30_000;
/** Time a try needs at least for its answer. */
const ANSWER_MS = 1_000;
const PLAIN_DELAY = /^(?:\d+(?:\.\d+)?|[A-Z][a-z]{2}, [\w :]+ GMT)$/;

/** How long after its start a call may begin another try. Leaves the
 *  reasoning reviewer's time free when that try begins; a slow answer can
 *  still use it up. */
export function retryWindowMs(
  config: ReviewerConfig,
  remainingMs: number,
): number {
  const floor = config.escalationReviewer ? HANDOFF_BUDGET_FLOOR_MS : 0;
  return Math.min(
    LAST_START_MS,
    config.timeoutMs - ANSWER_MS,
    remainingMs - ANSWER_MS - floor,
  );
}

export interface CallBound {
  /** Aborts when the review's signal does, or on the reviewer timeout. */
  bounded: AbortSignal;
  /** The review's own signal. */
  signal: AbortSignal;
  /** performance.now() time after which no retry starts. */
  retryUntil: number;
}

export function callBound(
  config: ReviewerConfig,
  signal: AbortSignal,
  remainingMs: number,
): CallBound {
  return {
    bounded: boundedSignal(config, signal),
    signal,
    retryUntil: performance.now() + retryWindowMs(config, remainingMs),
  };
}

interface Clock {
  now(): number;
  /** Resolves on abort too. */
  pause(ms: number, signal: AbortSignal): Promise<unknown>;
}

const realClock: Clock = {
  now: (): number => performance.now(),
  pause: async (ms: number, signal: AbortSignal): Promise<void> => {
    try {
      await sleep(ms, undefined, { signal });
    } catch {
      // The loop reports the abort.
    }
  },
};

function retryable(error: unknown): boolean {
  if (error instanceof APIError) return RETRY_STATUSES.has(error.status);
  return (
    error instanceof APIConnectionError &&
    !(error.cause instanceof RedirectNotFollowed)
  );
}

// The SDK's parser is private and RateLimitError exposes it; it misreads
// blank and repeated headers, so only one plain number or date gets through.
function serverDelay(error: APIError): number | undefined {
  const headers = new Headers(
    [...error.headers].filter(([, value]) => PLAIN_DELAY.test(value)),
  );
  return new RateLimitError(429, undefined, headers).retryAfterMs;
}

function pauseFor(
  error: unknown,
  attempt: number,
  leftMs: number,
): number | undefined {
  if (!retryable(error)) return;
  const base = RETRY_PAUSES_MS[attempt];
  if (base === undefined) return;
  const server = error instanceof APIError ? serverDelay(error) : undefined;
  const pause =
    server ?? Math.round(base * (1 - Math.random() * BACKOFF_JITTER));
  return pause > Math.min(LONGEST_PAUSE_MS, leftMs) ? undefined : pause;
}

function abortedAfter(error: unknown, last: unknown): unknown {
  return last !== undefined && error instanceof APIUserAbortError
    ? new APIUserAbortError(undefined, { cause: last })
    : error;
}

/** Sends until an answer comes. Throws the last error when it is not a
 *  temporary one, after three retries, or when the next pause does not fit.
 *  An abort after a failure carries that failure as its cause. */
export async function withRetries<T>(
  send: () => Promise<T>,
  limits: Pick<CallBound, "bounded" | "retryUntil">,
  clock: Clock = realClock,
): Promise<T> {
  let last: unknown;
  for (let attempt = 0; ; attempt++) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: each try waits for the previous one to fail, and the pause must end before the next request
      return await send();
    } catch (error) {
      if (limits.bounded.aborted) throw abortedAfter(error, last);
      const pause = pauseFor(error, attempt, limits.retryUntil - clock.now());
      if (pause === undefined) throw error;
      last = error;
      await clock.pause(pause, limits.bounded);
      if (limits.bounded.aborted)
        throw new APIUserAbortError(undefined, { cause: last });
    }
  }
}
