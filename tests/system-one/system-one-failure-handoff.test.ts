import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createV1ReviewerBackend } from "../../src/adapters/opencode/v1/backend-factory.ts";
import { V1ReviewerBackend } from "../../src/adapters/opencode/v1/reviewer-backend.ts";
import { createV2ReviewerBackend } from "../../src/adapters/opencode/v2/backend-factory.ts";
import type { V2HostApi } from "../../src/adapters/opencode/v2/host-api.ts";
import { V2ReviewerBackend } from "../../src/adapters/opencode/v2/reviewer-backend.ts";
import type { HandoffInfo } from "../../src/kernel/review-handoff.ts";
import type { ReviewExecutionResult } from "../../src/kernel/review-result.ts";
import type {
  ReviewerConfig,
  SystemOneEscalationMode,
} from "../../src/kernel/reviewer-config.ts";
import { resolveConfig } from "../../src/modules/config/services/config.ts";
import { HANDOFF_BUDGET_FLOOR_MS } from "../../src/modules/config/services/system-one-routing.ts";
import type { ReviewEnvelope } from "../../src/modules/context/models/review-envelope.ts";
import { ReviewAttempt } from "../../src/modules/review/services/review-attempt.ts";
import { evaluateReview } from "../../src/modules/review/services/review-engine.ts";
import { SystemOneReviewerBackend } from "../../src/modules/reviewer/services/backend.ts";
import type { Fetch } from "../../src/modules/reviewer/services/system-one-endpoint.ts";
import {
  createSystemOneInvoker,
  type SystemOneInvoke,
} from "../../src/modules/reviewer/services/system-one-invoker.ts";
import {
  createUiStatus,
  decodeUiStatus,
  encodeUiStatus,
  type ReviewUiStatus,
} from "../../src/modules/status/models/ui-protocol.ts";
import { parseUiStatus } from "../../src/modules/status/services/ui-status-parse.ts";
import { attributionText } from "../../src/ui/attribution.ts";
import { isRecord } from "../../src/utils/is-record.ts";
import { decision, defined, MockClient, request, runtime } from "../helpers.ts";
import { until } from "../poll-until.ts";
import { lifecycle } from "../v2-server-fixture.ts";
import {
  attemptWithRemaining,
  envelope,
  JEV_ANSWERS,
  JEV_MODEL,
  REASONING_DENY,
  REASONING_ESCALATE,
  REASONING_MODEL,
  reasoningAllow,
  response,
  reviewOnce,
  routedBackend,
  routingConfig,
} from "./system-one-fixtures.ts";
import type { Context as V2Context } from "./v2-activating-host.ts";

const KEY = "synthetic-opencode-key-0123456789";
const { start } = lifecycle();

let savedKey: string | undefined;
beforeEach(() => {
  savedKey = process.env.OPENCODE_API_KEY;
});
afterEach(() => {
  if (savedKey === undefined) delete process.env.OPENCODE_API_KEY;
  else process.env.OPENCODE_API_KEY = savedKey;
});

const MODES: readonly SystemOneEscalationMode[] = [
  "standard",
  "reasoning-first",
];

const hang: Fetch = (_url: string, init?: RequestInit): Promise<Response> =>
  new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    signal?.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });

/** A complete System One deny, on a connection that breaks before it ends. */
const brokenDeny: Fetch = async () => {
  const deny = JSON.stringify(response(JEV_ANSWERS.cleanDeny));
  let sent = false;
  return new Response(
    new ReadableStream({
      pull: (controller: ReadableStreamDefaultController) => {
        if (sent) controller.error(new TypeError("connection reset"));
        else controller.enqueue(new TextEncoder().encode(deny));
        sent = true;
      },
    }),
    { headers: { "content-type": "application/json" } },
  );
};

interface FailureCase {
  title: string;
  word: string;
  /** What the provider does; without it, the key is missing. */
  answer?: Fetch;
  timeoutMs?: number;
  remainingMs?: number;
  expectedRequests?: number;
  spyTimeout?: boolean;
}

const FAILURE_CASES: readonly FailureCase[] = [
  {
    title: "a plugin timeout",
    word: "timeout",
    timeoutMs: 50,
    answer: hang,
  },
  {
    title: "an SDK timeout",
    word: "timeout",
    timeoutMs: 50,
    answer: hang,
    spyTimeout: true,
  },
  {
    title: "a connection error",
    word: "transport",
    remainingMs: 16_000,
    answer: async () => {
      throw new TypeError("fetch failed");
    },
  },
  {
    title: "an answer cut off by a broken connection",
    word: "transport",
    remainingMs: 16_000,
    answer: brokenDeny,
  },
  {
    title: "a 400 prompt too long",
    word: "bad-request",
    answer: async () =>
      Response.json({ error: { message: "prompt too long" } }, { status: 400 }),
  },
  {
    title: "a 401",
    word: "auth",
    answer: async () =>
      Response.json({ error: { message: "invalid key" } }, { status: 401 }),
  },
  {
    title: "a 404",
    word: "not-found",
    answer: async () =>
      Response.json({ error: { message: "not found" } }, { status: 404 }),
  },
  {
    title: "a 429 after the repeats",
    word: "rate-limit",
    expectedRequests: 4,
    answer: async () =>
      Response.json(
        { error: { message: "rate limited" } },
        { status: 429, headers: { "retry-after-ms": "0" } },
      ),
  },
  {
    title: "a 500 after the repeats",
    word: "server",
    expectedRequests: 4,
    answer: async () =>
      Response.json(
        { error: { message: "server error" } },
        { status: 500, headers: { "retry-after-ms": "0" } },
      ),
  },
  { title: "a missing key", word: "no key" },
];

describe("a System One failure hands off", () => {
  const rows = FAILURE_CASES.flatMap((row) =>
    MODES.map((mode) => ({ ...row, mode })),
  );

  test.each(rows)("$mode: $title names $word", async (row) => {
    const config: ReviewerConfig = {
      ...routingConfig(row.mode),
      ...(row.timeoutMs === undefined ? {} : { timeoutMs: row.timeoutMs }),
    };
    const abortTimeout = row.spyTimeout
      ? spyOn(AbortSignal, "timeout").mockImplementation(
          () => new AbortController().signal,
        )
      : undefined;
    let requests = 0;
    let invoke: SystemOneInvoke | undefined;
    const { answer } = row;
    if (answer) {
      process.env.OPENCODE_API_KEY = KEY;
      invoke = createSystemOneInvoker(config, (url, init) => {
        requests++;
        return answer(url, init);
      });
    } else delete process.env.OPENCODE_API_KEY;
    let reasoningCalls = 0;
    const handoffs: HandoffInfo[] = [];
    const backend = new SystemOneReviewerBackend(
      config,
      async () => {
        reasoningCalls++;
        return REASONING_DENY;
      },
      REASONING_MODEL,
      invoke,
    );
    const attempt =
      row.remainingMs === undefined
        ? new ReviewAttempt("generation", 60_000)
        : attemptWithRemaining(row.remainingMs);
    try {
      const result = await backend.review(
        envelope(),
        attempt,
        undefined,
        (handoff) => {
          handoffs.push(handoff);
        },
      );
      expect(reasoningCalls).toBe(1);
      expect(result.reviewerEscalatedFrom?.trigger).toBe("jev-failure");
      expect(result.kind).toBe("deny");
      expect(handoffs).toEqual([
        {
          from: JEV_MODEL,
          to: REASONING_MODEL,
          trigger: "jev-failure",
          failureKind: row.word,
        },
      ]);
      if (answer) expect(requests).toBe(row.expectedRequests ?? 1);
    } finally {
      attempt.close("finished");
      abortTimeout?.mockRestore();
    }
  });

  test.each(["strict", "balanced", "permissive"] as const)(
    "standard: a partial allow escalates under %s",
    async (strictness) => {
      const config = routingConfig("standard", false, {
        reasoningReviewerAllowStrictness: strictness,
      });
      const { backend, calls } = routedBackend(config, "failure", async () =>
        reasoningAllow("partial"),
      );
      const result = await reviewOnce(backend);
      expect(calls()).toBe(1);
      expect(result).toMatchObject({
        kind: "escalate",
        reviewerOutcome: "allow",
        resolution: "reasoning-escalated",
        reviewerModel: REASONING_MODEL,
        reviewerEscalatedFrom: { model: JEV_MODEL, trigger: "jev-failure" },
      });
      expect(result.reason).toBe(
        "The reasoning reviewer did not find sufficient evidence to approve this request.",
      );
    },
  );

  test("standard: a reasoning deny is final", async () => {
    const { backend, calls } = routedBackend(
      routingConfig("standard"),
      "failure",
      async () => REASONING_DENY,
    );
    const result = await reviewOnce(backend);
    expect(calls()).toBe(1);
    expect(result.kind).toBe("deny");
    expect(result.decisionSource).toBe("llm-reviewer");
    expect(result.reviewerEscalatedFrom?.trigger).toBe("jev-failure");
  });

  function reviewedThroughEngine(
    backend: SystemOneReviewerBackend,
    config: ReviewerConfig,
  ): Promise<ReviewExecutionResult> {
    const pending = envelope();
    return evaluateReview(pending.request, config, {
      collect: async () => pending,
      review: (value: ReviewEnvelope) =>
        backend.review(value, new ReviewAttempt("generation", 60_000)),
      active: () => true,
      auxiliarySession: () => false,
      observe: () => {},
    });
  }

  test("standard: a reasoning escalate goes to the user with onReviewerFailure deny", async () => {
    const config = routingConfig("standard", false, {
      riskPolicy: { onReviewerFailure: "deny" },
    });
    const { backend, calls } = routedBackend(
      config,
      "failure",
      async () => REASONING_ESCALATE,
    );
    const result = await reviewedThroughEngine(backend, config);
    expect(calls()).toBe(1);
    expect(result).toMatchObject({
      kind: "escalate",
      escalationDisposition: "manual",
      resolution: "reasoning-escalated",
      reviewerEscalatedFrom: { model: JEV_MODEL, trigger: "jev-failure" },
    });
  });

  test("standard: a reasoning escalate is denied with escalationMode deny", async () => {
    const config = routingConfig("standard", false, {
      escalationMode: "deny",
    });
    const { backend, calls } = routedBackend(
      config,
      "failure",
      async () => REASONING_ESCALATE,
    );
    const result = await reviewedThroughEngine(backend, config);
    expect(calls()).toBe(1);
    expect(result).toMatchObject({
      kind: "deny",
      escalationDisposition: "deny",
      resolution: "reasoning-escalated",
      reviewerEscalatedFrom: { model: JEV_MODEL, trigger: "jev-failure" },
    });
  });

  test.each(["manual", "deny"] as const)(
    "standard: a throwing reasoning reviewer follows onReviewerFailure %s",
    async (value) => {
      const config = routingConfig("standard", false, {
        riskPolicy: { onReviewerFailure: value },
      });
      const { backend, calls } = routedBackend(config, "failure", async () => {
        throw new Error("synthetic reasoning outage");
      });
      const result = await reviewOnce(backend);
      expect(calls()).toBe(1);
      expect(result).toMatchObject({
        kind: value === "deny" ? "deny" : "escalate",
        escalationDisposition: value,
        resolution: "reasoning-unavailable",
        reviewerEscalatedFrom: { model: JEV_MODEL, trigger: "jev-failure" },
      });
    },
  );

  test.each(["manual", "deny"] as const)(
    "standard: less than 15 seconds left follows onReviewerFailure %s",
    async (value) => {
      const config = routingConfig("standard", false, {
        riskPolicy: { onReviewerFailure: value },
      });
      const { backend, calls } = routedBackend(config, "failure");
      const result = await reviewOnce(
        backend,
        attemptWithRemaining(HANDOFF_BUDGET_FLOOR_MS - 1),
      );
      expect(calls()).toBe(0);
      expect(result).toMatchObject({
        kind: value === "deny" ? "deny" : "escalate",
        escalationDisposition: value,
        resolution: "budget-exhausted",
      });
      expect(result.reviewerEscalatedFrom).toBeUndefined();
      expect(result.reason).toContain(
        "No review time left for the reasoning reviewer after System One failed:",
      );
    },
  );

  test("standard: a cancelled attempt makes no reasoning call", async () => {
    const { backend, calls } = routedBackend(
      routingConfig("standard"),
      "failure",
    );
    const attempt = new ReviewAttempt("generation", 60_000);
    attempt.close("cancelled");
    const handoffs: HandoffInfo[] = [];
    const result = await backend.review(
      envelope(),
      attempt,
      undefined,
      (handoff) => {
        handoffs.push(handoff);
      },
    );
    expect(calls()).toBe(0);
    expect(handoffs).toEqual([]);
    expect(result.reviewerEscalatedFrom).toBeUndefined();
    expect(result.kind).toBe("escalate");
  });
});

describe("host factories without a reasoning reviewer", () => {
  test("V1 factory: a failure goes to the user and asks no second reviewer", async () => {
    delete process.env.OPENCODE_API_KEY;
    const reviewed = spyOn(V1ReviewerBackend.prototype, "review");
    const backend = createV1ReviewerBackend(
      runtime().ctx,
      resolveConfig({ model: JEV_MODEL }),
      () => {},
      () => {},
    );
    const attempt = new ReviewAttempt("generation", 60_000);
    try {
      const result = await backend.review(envelope(), attempt);
      expect(reviewed).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        kind: "escalate",
        decisionSource: "failure-safe",
        escalationDisposition: "manual",
        resolution: "reviewer",
      });
      expect(result.reason).toContain("System One reviewer failed");
      expect(result.reviewerEscalatedFrom).toBeUndefined();
    } finally {
      attempt.close("finished");
      reviewed.mockRestore();
      await backend.waitForIdle();
    }
  });

  test("V2 factory: a failure goes to the user and asks no second reviewer", async () => {
    delete process.env.OPENCODE_API_KEY;
    const reviewed = spyOn(V2ReviewerBackend.prototype, "review");
    const config = resolveConfig({ model: JEV_MODEL });
    const backend = createV2ReviewerBackend({} as V2Context, config, undefined);
    const attempt = new ReviewAttempt("generation", 60_000);
    try {
      const result = await backend.review(
        envelope(),
        attempt,
        {} as V2HostApi,
        undefined,
        { config },
      );
      expect(reviewed).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        kind: "escalate",
        decisionSource: "failure-safe",
        escalationDisposition: "manual",
        resolution: "reviewer",
      });
      expect(result.reason).toContain("System One reviewer failed");
      expect(result.reviewerEscalatedFrom).toBeUndefined();
    } finally {
      attempt.close("finished");
      reviewed.mockRestore();
      await backend.dispose();
    }
  });
});

describe("host factories with a reasoning reviewer in standard mode", () => {
  test("V1 factory: a failure asks the reasoning reviewer once", async () => {
    delete process.env.OPENCODE_API_KEY;
    const config = routingConfig("standard");
    const secondary = spyOn(
      V1ReviewerBackend.prototype,
      "review",
    ).mockImplementation(async () => reasoningAllow("sufficient"));
    const backend = createV1ReviewerBackend(
      runtime().ctx,
      config,
      () => {},
      () => {},
    );
    const attempt = new ReviewAttempt("generation", 60_000);
    try {
      const result = await backend.review(envelope(), attempt);
      expect(secondary).toHaveBeenCalledTimes(1);
      expect(result.kind).toBe("allow");
      expect(result.reviewerModel).toBe(REASONING_MODEL);
      expect(result.reviewerEscalatedFrom).toMatchObject({
        model: JEV_MODEL,
        trigger: "jev-failure",
      });
    } finally {
      attempt.close("finished");
      secondary.mockRestore();
      await backend.waitForIdle();
    }
  });

  test("V2 factory: a failure asks the reasoning reviewer once", async () => {
    delete process.env.OPENCODE_API_KEY;
    const config = routingConfig("standard");
    const secondary = spyOn(
      V2ReviewerBackend.prototype,
      "review",
    ).mockImplementation(async () => reasoningAllow("sufficient"));
    const base = await mkdtemp(join(tmpdir(), "reviewer-isolated-v2-test-"));
    const backend = createV2ReviewerBackend({} as V2Context, config, base);
    const attempt = new ReviewAttempt("generation", 60_000);
    try {
      const result = await backend.review(
        envelope(),
        attempt,
        {} as V2HostApi,
        undefined,
        { config },
      );
      expect(secondary).toHaveBeenCalledTimes(1);
      expect(result.kind).toBe("allow");
      expect(result.reviewerModel).toBe(REASONING_MODEL);
      expect(result.reviewerEscalatedFrom).toMatchObject({
        model: JEV_MODEL,
        trigger: "jev-failure",
      });
    } finally {
      attempt.close("finished");
      secondary.mockRestore();
      await backend.dispose();
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe("an allowed review after a System One failure", () => {
  test("V1 host: the status carries the hand-off and the audit keeps it", async () => {
    delete process.env.OPENCODE_API_KEY;
    const client = new MockClient();
    client.nextStructured = decision("allow");
    const harness = runtime(client, routingConfig("standard"));
    try {
      harness.runtime.handle(request());
      await harness.runtime.waitForIdle();
      const final = defined(client.uiStatuses.at(-1), "final status");
      expect(final.phase).toBe("approved");
      expect(final.handoff).toEqual({
        from: JEV_MODEL,
        to: REASONING_MODEL,
        trigger: "jev-failure",
        failureKind: "no key",
      });
      expect(attributionText(final)).toBe(
        "gpt-5.6-luna after System One failed (no key)",
      );
      expect(client.prompts).toHaveLength(1);
      const record = defined(harness.ctx.auditRecords[0], "audit record");
      expect(record.outcome).toBe("allow");
      expect(record.reviewerEscalatedFrom).toEqual({
        model: JEV_MODEL,
        reason: `System One reviewer failed (Error): Missing OPENCODE_API_KEY for System One reviewer ${JEV_MODEL}`,
        trigger: "jev-failure",
      });
    } finally {
      await harness.runtime.dispose();
    }
  });

  test("V2 host: the status carries the hand-off and the audit keeps it", async () => {
    const config = routingConfig("standard");
    const { backend } = routedBackend(config, "failure", async () =>
      reasoningAllow("sufficient"),
    );
    const routed = await reviewOnce(backend);
    expect(routed.kind).toBe("allow");
    const handoff: HandoffInfo = {
      from: JEV_MODEL,
      to: REASONING_MODEL,
      trigger: "jev-failure",
      failureKind: "error",
    };
    const statuses: (ReviewUiStatus | undefined)[] = [];
    const harness = await start({
      config,
      result: routed,
      handoff,
      emit: async (_name: string, payload: unknown) => {
        statuses.push(
          isRecord(payload) ? parseUiStatus(payload.status) : undefined,
        );
      },
    });
    const input = harness.input();
    await harness.evaluate(input);
    await until(
      () => statuses.some((status) => status?.phase === "approved"),
      "final status",
    );
    expect(input.effect).toBe("allow");
    expect(statuses[1]).toMatchObject({ phase: "reviewing", handoff });
    const final = defined(statuses.at(-1), "final status");
    expect(final.phase).toBe("approved");
    expect(final.handoff).toEqual(handoff);
    expect(attributionText(final)).toBe(
      "gpt-5.6-luna after System One failed (error)",
    );
    await harness.dispose();
    const [record] = await harness.records();
    expect(record?.outcome).toBe("allow");
    expect(record?.reviewerEscalatedFrom).toEqual({
      model: JEV_MODEL,
      reason: "System One reviewer failed (Error): synthetic transport failure",
      trigger: "jev-failure",
    });
  });
});

describe("failure words in the status protocol", () => {
  test.each(["no key", "no setting"])(
    "the status parser and bounds accept %p",
    (failureKind) => {
      const status = createUiStatus(request(), "approved", {
        model: JEV_MODEL,
        variant: "system-one",
        timeoutMs: 10_000,
        handoff: {
          from: JEV_MODEL,
          to: REASONING_MODEL,
          trigger: "jev-failure",
          failureKind,
        },
      });
      expect(decodeUiStatus(encodeUiStatus(status))?.handoff?.failureKind).toBe(
        failureKind,
      );
    },
  );
});
