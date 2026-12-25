import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  APIConnectionError,
  APIError,
  APITimeoutError,
  APIUserAbortError,
  RateLimitError,
} from "@typesafe-ai/sdk";
import { resolveConfig } from "../../src/modules/config/services/config.ts";
import { formatFailureReason } from "../../src/modules/decision/failure-reason.ts";
import { SystemOneReviewerBackend } from "../../src/modules/reviewer/services/backend.ts";
import { requestFailure } from "../../src/modules/reviewer/services/system-one-bound.ts";
import type { Fetch } from "../../src/modules/reviewer/services/system-one-endpoint.ts";
import { createSystemOneInvoker } from "../../src/modules/reviewer/services/system-one-invoker.ts";
import {
  retryWindowMs,
  withRetries,
} from "../../src/modules/reviewer/services/system-one-retry.ts";
import { failureKind } from "../../src/modules/status/models/failure-kind.ts";
import {
  attemptWithRemaining,
  JEV_MODEL,
  REASONING_DENY,
  REASONING_MODEL,
  reviewOnce,
  routingConfig,
} from "./system-one-fixtures.ts";

const KEY = "synthetic-opencode-key-0123456789";
const state = {
  trustedPolicy: { reviewer: "policy", tenant: "tenant" },
  untrustedEvidence: "evidence",
};
const signal: AbortSignal = new AbortController().signal;

function fakeClock(): {
  waits: number[];
  advance: (ms: number) => void;
  now: () => number;
  pause: (ms: number) => Promise<void>;
} {
  let time = 0;
  const waits: number[] = [];
  return {
    waits,
    advance(ms: number): void {
      time += ms;
    },
    now: (): number => time,
    pause: (ms: number): Promise<void> => {
      waits.push(ms);
      time += ms;
      return Promise.resolve();
    },
  };
}

function failed(status: number, headers?: HeadersInit): APIError {
  return APIError.fromResponse(
    status,
    { error: { message: "synthetic" } },
    new Headers(headers),
  );
}

/** A fetch that never answers and rejects with the signal's reason on abort. */
const hang: Fetch = (_url: string, init?: RequestInit): Promise<Response> =>
  new Promise<Response>((_resolve, reject) => {
    const abortSignal = init?.signal;
    if (abortSignal?.aborted) {
      reject(abortSignal.reason);
      return;
    }
    abortSignal?.addEventListener("abort", () => reject(abortSignal.reason), {
      once: true,
    });
  });

async function caught(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
  } catch (error) {
    return error;
  }
  throw new Error("expected a failure");
}

/** Message, stack, body and every cause, as one text. */
function surfacedText(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    parts.push(
      current.message,
      current.stack ?? "",
      JSON.stringify(current, Object.getOwnPropertyNames(current)),
    );
    const body = (current as { body?: unknown }).body;
    if (body !== undefined) parts.push(JSON.stringify(body));
    current = current.cause;
  }
  return parts.join("\n");
}

describe("System One retry policy", () => {
  const previousKey = process.env.OPENCODE_API_KEY;
  beforeEach(() => {
    process.env.OPENCODE_API_KEY = KEY;
  });
  afterEach(() => {
    if (previousKey === undefined) delete process.env.OPENCODE_API_KEY;
    else process.env.OPENCODE_API_KEY = previousKey;
  });

  test("the window is the smallest of the last start, the timeout and the budget", () => {
    const defaults = resolveConfig({});
    expect(retryWindowMs(defaults, Number.POSITIVE_INFINITY)).toBe(30_000);
    expect(
      retryWindowMs(
        { ...defaults, timeoutMs: 5_000 },
        Number.POSITIVE_INFINITY,
      ),
    ).toBe(4_000);
    expect(retryWindowMs(defaults, 18_000)).toBe(17_000);
    expect(retryWindowMs(routingConfig("standard"), 18_000)).toBe(2_000);
    expect(retryWindowMs(routingConfig("reasoning-first"), 18_000)).toBe(2_000);
  });

  test("three growing pauses, then the last error", async () => {
    const errors = Array.from({ length: 4 }, () => failed(503));
    let requests = 0;
    const clock = fakeClock();
    const error = await caught(
      withRetries(
        async () => {
          const next = errors[requests++];
          if (next === undefined) throw new Error("unexpected request");
          throw next;
        },
        { bounded: signal, retryUntil: 30_000 },
        clock,
      ),
    );
    expect(requests).toBe(4);
    expect(clock.waits).toHaveLength(3);
    expect(clock.waits[0]).toBeGreaterThanOrEqual(375);
    expect(clock.waits[0]).toBeLessThanOrEqual(500);
    expect(clock.waits[1]).toBeGreaterThanOrEqual(750);
    expect(clock.waits[1]).toBeLessThanOrEqual(1_000);
    expect(clock.waits[2]).toBeGreaterThanOrEqual(1_500);
    expect(clock.waits[2]).toBeLessThanOrEqual(2_000);
    expect(error).toBe(errors[3]);
  });

  test("tries again after a temporary failure and after no other", async () => {
    const passing: Array<() => unknown> = [
      ...[408, 429, 500, 502, 503, 504, 529].map(
        (status) => (): unknown => failed(status),
      ),
      (): unknown => new APIConnectionError(),
    ];
    for (const makeError of passing) {
      let requests = 0;
      const value = await withRetries(
        async () => {
          requests++;
          if (requests === 1) throw makeError();
          return "value";
        },
        { bounded: signal, retryUntil: 30_000 },
        fakeClock(),
      );
      expect(requests).toBe(2);
      expect(value).toBe("value");
    }

    const permanent: Array<() => unknown> = [
      ...[400, 401, 402, 403, 404, 409, 422, 501].map(
        (status) => (): unknown => failed(status),
      ),
      (): unknown => new Error("x"),
    ];
    for (const makeError of permanent) {
      const error = makeError();
      let requests = 0;
      const thrown = await caught(
        withRetries(
          async () => {
            requests++;
            throw error;
          },
          { bounded: signal, retryUntil: 30_000 },
          fakeClock(),
        ),
      );
      expect(requests).toBe(1);
      expect(thrown).toBe(error);
    }
  });

  test("follows a delay of 10 s and refuses 11 s", async () => {
    const clock = fakeClock();
    let requests = 0;
    const value = await withRetries(
      async () => {
        requests++;
        if (requests === 1) throw failed(429, { "Retry-After": "10" });
        return "value";
      },
      { bounded: signal, retryUntil: 30_000 },
      clock,
    );
    expect(value).toBe("value");
    expect(clock.waits).toEqual([10_000]);

    const refusedClock = fakeClock();
    let refusedRequests = 0;
    const error = failed(429, { "Retry-After": "11" });
    const thrown = await caught(
      withRetries(
        async () => {
          refusedRequests++;
          throw error;
        },
        { bounded: signal, retryUntil: 30_000 },
        refusedClock,
      ),
    );
    expect(refusedRequests).toBe(1);
    expect(refusedClock.waits).toEqual([]);
    expect(thrown).toBe(error);
  });

  test("starts no try after the limit", async () => {
    const clock = fakeClock();
    let requests = 0;
    const value = await withRetries(
      async () => {
        requests++;
        if (requests === 1) throw failed(503, { "retry-after-ms": "1000" });
        return "value";
      },
      { bounded: signal, retryUntil: 1_000 },
      clock,
    );
    expect(value).toBe("value");
    expect(requests).toBe(2);

    const error = failed(503, { "retry-after-ms": "1001" });
    let refusedRequests = 0;
    const thrown = await caught(
      withRetries(
        async () => {
          refusedRequests++;
          throw error;
        },
        { bounded: signal, retryUntil: 1_000 },
        fakeClock(),
      ),
    );
    expect(refusedRequests).toBe(1);
    expect(thrown).toBe(error);
  });

  test("slow failures are tried again only within the window", async () => {
    const slow = async (
      ms: number,
    ): Promise<{ requests: number; error: unknown; last: unknown }> => {
      let requests = 0;
      let last: unknown;
      const clock = fakeClock();
      const error = await caught(
        withRetries(
          async () => {
            requests++;
            clock.advance(ms);
            last = failed(504);
            throw last;
          },
          {
            bounded: signal,
            retryUntil: retryWindowMs(
              resolveConfig({}),
              Number.POSITIVE_INFINITY,
            ),
          },
          clock,
        ),
      );
      return { requests, error, last };
    };
    const eleven = await slow(11_000);
    expect(eleven.requests).toBe(3);
    expect(eleven.error).toBe(eleven.last);

    const sixty = await slow(60_000);
    expect(sixty.requests).toBe(1);
    expect(sixty.error).toBe(sixty.last);
  });

  test("a date as Retry-After sets the pause", async () => {
    const clock = fakeClock();
    let requests = 0;
    await withRetries(
      async () => {
        requests++;
        if (requests === 1)
          throw failed(429, {
            "Retry-After": new Date(Date.now() + 5_000).toUTCString(),
          });
        return "value";
      },
      { bounded: signal, retryUntil: 30_000 },
      clock,
    );
    expect(clock.waits).toHaveLength(1);
    expect(clock.waits[0]).toBeGreaterThan(3_000);
    expect(clock.waits[0]).toBeLessThanOrEqual(5_000);

    const pastClock = fakeClock();
    let pastRequests = 0;
    await withRetries(
      async () => {
        pastRequests++;
        if (pastRequests === 1)
          throw failed(429, {
            "Retry-After": new Date(Date.now() - 5_000).toUTCString(),
          });
        return "value";
      },
      { bounded: signal, retryUntil: 30_000 },
      pastClock,
    );
    expect(pastClock.waits).toEqual([0]);
  });

  test("a server that always says 0 is asked four times", async () => {
    const errors = Array.from({ length: 4 }, () =>
      failed(429, { "Retry-After": "0" }),
    );
    let requests = 0;
    const clock = fakeClock();
    const error = await caught(
      withRetries(
        async () => {
          const next = errors[requests++];
          if (next === undefined) throw new Error("unexpected request");
          throw next;
        },
        { bounded: signal, retryUntil: 30_000 },
        clock,
      ),
    );
    expect(requests).toBe(4);
    expect(clock.waits).toEqual([0, 0, 0]);
    expect(error).toBe(errors[3]);
  });

  test("a blank, repeated or unreadable delay uses the own pause", async () => {
    const repeatedDate = new Date(Date.now() + 5_000).toUTCString();
    const delays: HeadersInit[] = [
      { "Retry-After": "" },
      { "Retry-After": "-5" },
      { "Retry-After": "abc" },
      { "Retry-After": "12, 12" },
      { "Retry-After": "60, 60" },
      { "Retry-After": "in 5" },
      { "Retry-After": `${repeatedDate}, ${repeatedDate}` },
      { "retry-after-ms": "" },
      { "retry-after-ms": "5, 5" },
    ];
    for (const headers of delays) {
      const clock = fakeClock();
      let requests = 0;
      await withRetries(
        async () => {
          requests++;
          if (requests === 1) throw failed(429, headers);
          return "value";
        },
        { bounded: signal, retryUntil: 30_000 },
        clock,
      );
      expect(clock.waits).toHaveLength(1);
      expect(clock.waits[0]).toBeGreaterThanOrEqual(375);
      expect(clock.waits[0]).toBeLessThanOrEqual(500);
    }
    const clock = fakeClock();
    let requests = 0;
    await withRetries(
      async () => {
        requests++;
        if (requests === 1)
          throw failed(429, {
            "retry-after-ms": "",
            "Retry-After": "5",
          });
        return "value";
      },
      { bounded: signal, retryUntil: 30_000 },
      clock,
    );
    expect(clock.waits).toEqual([5_000]);

    const fractionalClock = fakeClock();
    let fractionalRequests = 0;
    await withRetries(
      async () => {
        fractionalRequests++;
        if (fractionalRequests === 1)
          throw failed(429, { "retry-after-ms": "250.5" });
        return "value";
      },
      { bounded: signal, retryUntil: 30_000 },
      fractionalClock,
    );
    expect(fractionalClock.waits).toEqual([250.5]);
  });

  test("a late timeout is not tried again", async () => {
    const clock = fakeClock();
    let requests = 0;
    const error = new APITimeoutError(5_000);
    const thrown = await caught(
      withRetries(
        async () => {
          requests++;
          clock.advance(5_000);
          throw error;
        },
        { bounded: signal, retryUntil: 4_000 },
        clock,
      ),
    );
    expect(requests).toBe(1);
    expect(thrown).toBe(error);
  });

  test("a timeout after a connection failure names both", async () => {
    const controller = new AbortController();
    const clock = fakeClock();
    let requests = 0;
    const error = await caught(
      withRetries(
        async () => {
          requests++;
          if (requests === 1)
            throw new APIConnectionError("Connection error: fetch failed");
          controller.abort(
            new DOMException("The operation timed out.", "TimeoutError"),
          );
          throw new APIUserAbortError();
        },
        { bounded: controller.signal, retryUntil: 30_000 },
        clock,
      ),
    );
    const failure = requestFailure(
      error,
      { ...resolveConfig({ model: JEV_MODEL }), timeoutMs: 3_000 },
      controller.signal,
      signal,
    );
    expect(requests).toBe(2);
    expect(formatFailureReason("System One reviewer", failure)).toBe(
      "System One reviewer failed (Error): System One request timed out after 3000 ms; caused by: Connection error: fetch failed",
    );
  });

  test("a delay that does not fit fails at once with the server's error", async () => {
    const config = { ...resolveConfig({ model: JEV_MODEL }), timeoutMs: 5_000 };
    let requests = 0;
    const invoke = createSystemOneInvoker(config, async () => {
      requests++;
      return Response.json(
        { error: { message: "slow down" } },
        { status: 429, headers: { "Retry-After": "30" } },
      );
    });
    const started = performance.now();
    const error = await caught(invoke(state, signal));
    expect(requests).toBe(1);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as Error).message).toContain("429");
  });

  test("time running out in a retry names the last error, without the key", async () => {
    const config = { ...resolveConfig({ model: JEV_MODEL }), timeoutMs: 3_000 };
    let requests = 0;
    const invoke = createSystemOneInvoker(config, async (url, init) => {
      requests++;
      if (requests === 1)
        return Response.json(
          { error: { message: `bad key ${KEY}` } },
          { status: 503, headers: { "retry-after-ms": "0" } },
        );
      return hang(url, init);
    });
    const error = await caught(invoke(state, signal));
    expect(requests).toBe(2);
    const reason = formatFailureReason("System One reviewer", error);
    expect(reason).toContain("timed out after 3000 ms");
    expect(reason).toContain("503");
    expect(failureKind(reason)).toBe("timeout");
    expect(`${reason}\n${surfacedText(error)}`).not.toContain(KEY);
  });

  test("a redirect is sent once and reported as a transport failure", async () => {
    const config = resolveConfig({ model: JEV_MODEL });
    const expected =
      "System One reviewer failed (APIConnectionError): Connection error: System One endpoint answered with a redirect; redirects are not followed; caused by: System One endpoint answered with a redirect; redirects are not followed";
    for (const status of [302, 307]) {
      let requests = 0;
      const invoke = createSystemOneInvoker(config, async () => {
        requests++;
        return new Response(null, {
          status,
          headers: { Location: `https://evil.example.com/steal?k=${KEY}` },
        });
      });
      const error = await caught(invoke(state, signal));
      expect(requests).toBe(1);
      const reason = formatFailureReason("System One reviewer", error);
      expect(reason).toBe(expected);
      expect(failureKind(reason)).toBe("transport");
      const text = `${reason}\n${surfacedText(error)}`;
      expect(text).not.toContain(KEY);
      expect(text).not.toContain("evil.example.com");
    }
  });

  test("a review with too little time left sends once", async () => {
    const config = routingConfig("reasoning-first");
    let requests = 0;
    const invoke = createSystemOneInvoker(config, async () => {
      requests++;
      return Response.json(
        { error: { message: "server error" } },
        { status: 500 },
      );
    });
    const error = await caught(invoke(state, signal, 16_000));
    expect(requests).toBe(1);
    expect(error).toMatchObject({ status: 500 });
  });

  test("reasoning-first hands off at once when the delay does not fit", async () => {
    const config = routingConfig("reasoning-first");
    let requests = 0;
    const invoke = createSystemOneInvoker(config, async () => {
      requests++;
      return Response.json(
        { error: { message: "rate limited" } },
        { status: 429, headers: { "Retry-After": "30" } },
      );
    });
    let reasoningCalls = 0;
    const backend = new SystemOneReviewerBackend(
      config,
      async () => {
        reasoningCalls++;
        return REASONING_DENY;
      },
      REASONING_MODEL,
      invoke,
    );
    const result = await reviewOnce(backend);
    expect(requests).toBe(1);
    expect(reasoningCalls).toBe(1);
    expect(result.kind).toBe("deny");
  });

  test("the backend passes the review time left to the request", async () => {
    const config = routingConfig("reasoning-first");
    let requests = 0;
    let reasoningCalls = 0;
    const backend = new SystemOneReviewerBackend(
      config,
      async () => {
        reasoningCalls++;
        return REASONING_DENY;
      },
      REASONING_MODEL,
      createSystemOneInvoker(config, async () => {
        requests++;
        return Response.json(
          { error: { message: "server error" } },
          { status: 500 },
        );
      }),
    );
    const result = await reviewOnce(backend, attemptWithRemaining(16_000));
    expect(requests).toBe(1);
    expect(reasoningCalls).toBe(1);
    expect(result.kind).toBe("deny");
  });

  test("a cancelled review stops in the second request", async () => {
    const config = resolveConfig({ model: JEV_MODEL });
    const controller = new AbortController();
    let requests = 0;
    const invoke = createSystemOneInvoker(config, async (url, init) => {
      requests++;
      if (requests === 1)
        return Response.json(
          { error: { message: "Unavailable" } },
          { status: 503, headers: { "retry-after-ms": "0" } },
        );
      controller.abort(new Error("Review cancelled"));
      return hang(url, init);
    });
    const error = await caught(invoke(state, controller.signal));
    expect((error as Error).message).toMatch(/aborted/);
    expect(requests).toBe(2);
  });

  test("the host lookup uses up time from the retry window", async () => {
    const config = {
      ...resolveConfig({
        model: "omniroute/decision-1",
        systemOneProvider: {
          providerID: "omniroute",
          modelIDs: ["decision-1"],
        },
      }),
      timeoutMs: 1_100,
    };
    let requests = 0;
    const invoke = createSystemOneInvoker(
      config,
      async () => {
        requests++;
        return Response.json(
          { error: { message: "Unavailable" } },
          { status: 503, headers: { "retry-after-ms": "0" } },
        );
      },
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return {
          baseURL: "https://gw.example.com/v1",
          apiKey: "synthetic-host-key-0123456789",
        };
      },
    );
    const error = await caught(invoke(state, signal));
    expect(requests).toBe(1);
    expect(error).toMatchObject({ status: 503 });
  });

  test("a request that never gets an answer is reported as a plain timeout without a cause", async () => {
    const config = { ...resolveConfig({ model: JEV_MODEL }), timeoutMs: 50 };
    let requests = 0;
    const invoke = createSystemOneInvoker(config, async (url, init) => {
      requests++;
      return hang(url, init);
    });
    const error = await caught(invoke(state, signal));
    expect(requests).toBe(1);
    const failure = error as Error;
    expect(failure.cause).toBeUndefined();
    expect(formatFailureReason("System One reviewer", failure)).toBe(
      "System One reviewer failed (Error): System One request timed out after 50 ms",
    );
  });
});
