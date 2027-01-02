import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClientResponse } from "../src/adapters/opencode/types.ts";
import { createV2ReviewerBackend } from "../src/adapters/opencode/v2/backend-factory.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type {
  EscalationReviewerConfig,
  ReviewerConfig,
} from "../src/kernel/reviewer-config.ts";
import { DEFAULT_RISK_POLICY } from "../src/modules/config/models/config-risk-policy.ts";
import { config, decision, MockClient, request, runtime } from "./helpers.ts";
import type { ModelSpec } from "./runtime/runtime-session-model-fixture.ts";
import {
  promptTextOf,
  systemTextOf,
} from "./runtime/runtime-session-model-fixture.ts";
import {
  JEV_ANSWERS,
  JEV_MODEL,
  REASONING_MODEL,
  response,
  routingConfig,
} from "./system-one/system-one-fixtures.ts";
import { cleanUpV2ReviewFixtures, scratchBase } from "./v2-review-fixture.ts";
import {
  catalogModels,
  type V2Harness,
  v2Harness,
} from "./v2-session-model-fixture.ts";

cleanUpV2ReviewFixtures();

const WINDOW = 16_000;
const NEWEST = "NEWEST_MESSAGE";
const OLDEST = "OLDEST_MESSAGE";
const SHORTENED_REASON =
  "older messages were left out to fit the model's context window";
const TOO_LONG =
  "This request does not fit the model's context window (16,000 tokens).";
const V1_ADDED_CHARS = 9_600;
const V2_ADDED_CHARS = 1_500;
const SECOND: string = REASONING_MODEL;
const SLASH = SECOND.indexOf("/");
const SECOND_PROVIDER = SECOND.slice(0, SLASH);
const SECOND_MODEL = SECOND.slice(SLASH + 1);

const bases: string[] = [];
afterEach(() => {
  for (const base of bases.splice(0))
    rmSync(base, { recursive: true, force: true });
});

function limitFor(tokens: number): number {
  return Math.floor(tokens * 0.75 * 3.2);
}

function transcriptMessages(): ReadonlyArray<{ id: string; text: string }> {
  return [
    ...Array.from({ length: 5 }, (_, index) => ({
      id: `old${index}`,
      text:
        index === 0
          ? `${OLDEST} old 0 ${"x".repeat(5_955)}`
          : `old ${index} ${"x".repeat(5_940)}`,
    })),
    { id: "newest", text: NEWEST },
  ];
}

function v1Context(): unknown[] {
  return transcriptMessages().map(({ id, text }) => ({
    info: { id, role: "assistant" },
    parts: [{ type: "text", text }],
  }));
}

function v2Context(): unknown[] {
  return transcriptMessages().map(({ id, text }, index) => ({
    type: "assistant",
    id,
    content: [{ type: "text", text }],
    time: { created: index + 1 },
  }));
}

function withProviders(
  client: MockClient,
  answer: () => Promise<ClientResponse<unknown>>,
): { calls: unknown[] } {
  const calls: unknown[] = [];
  Object.assign(client, {
    config: {
      providers: (options: unknown) => {
        calls.push(options);
        return answer();
      },
    },
  });
  return { calls };
}

function listedWindow(
  contextTokens: number,
): () => Promise<ClientResponse<unknown>> {
  return async () => ({
    data: {
      providers: [
        {
          id: SECOND_PROVIDER,
          models: {
            [SECOND_MODEL]: { limit: { context: contextTokens } },
          },
        },
      ],
    },
  });
}

async function withJev<T>(
  answers: Record<string, unknown>,
  run: () => Promise<T>,
): Promise<T> {
  const previousKey = process.env.OPENCODE_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.OPENCODE_API_KEY = "synthetic-opencode-key";
  globalThis.fetch = (async (): Promise<Response> =>
    Response.json(response(answers))) as unknown as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENCODE_API_KEY;
    else process.env.OPENCODE_API_KEY = previousKey;
  }
}

function escalation(
  overrides: Partial<EscalationReviewerConfig> = {},
): EscalationReviewerConfig {
  return {
    model: SECOND,
    variant: "medium",
    outputFormat: "text",
    timeoutMs: 5_000,
    ...overrides,
  };
}

function v1Run(
  client: MockClient,
  overrides: Partial<ReviewerConfig> = {},
): ReturnType<typeof runtime> {
  const base = mkdtempSync(join(tmpdir(), "reviewer-second-window-"));
  bases.push(base);
  return runtime(
    client,
    routingConfig("standard", false, {
      timeoutMs: 5_000,
      escalationReviewer: escalation(),
      ...overrides,
    }),
    undefined,
    { reviewerDirectoryBase: base },
  );
}

function v1Client(answer: () => Promise<ClientResponse<unknown>>): {
  client: MockClient;
  calls: unknown[];
} {
  const client = new MockClient();
  client.messageData = v1Context();
  client.nextText = JSON.stringify(decision("allow"));
  const { calls } = withProviders(client, answer);
  return { client, calls };
}

function v2Run(
  overrides: Partial<ReviewerConfig> = {},
  options: {
    specs?: readonly ModelSpec[];
    context?: unknown[];
    list?: V2Harness["list"];
  } = {},
): { harness: V2Harness; dispose: () => Promise<void> } {
  const merged = {
    model: JEV_MODEL,
    timeoutMs: 5_000,
    escalationReviewer: escalation(),
    ...overrides,
  };
  const backend = createV2ReviewerBackend(
    {} as Parameters<typeof createV2ReviewerBackend>[0],
    config(merged),
    scratchBase(),
  );
  const harness = v2Harness({
    config: merged,
    specs: options.specs ?? [
      {
        model: SECOND,
        context: WINDOW,
        tools: true,
        variants: ["medium", "high"],
      },
    ],
    backend,
  });
  if (options.context !== undefined) harness.mainContext = options.context;
  if (options.list !== undefined) harness.list = options.list;
  return { harness, dispose: () => backend.dispose() };
}

function assertFits(
  result: ReviewExecutionResult,
  prompt: string,
  system: string,
  addedChars: number,
): void {
  expect(result.kind).toBe("allow");
  expect(system.length + prompt.length).toBeLessThanOrEqual(
    limitFor(WINDOW) - addedChars,
  );
}

describe("OpenCode 1 second reviewer window", () => {
  test("after a hand-over the prompt fits the second model's window", async () => {
    const command = "echo SECOND_REVIEW_COMMAND";
    const { client, calls } = v1Client(listedWindow(WINDOW));
    const harness = v1Run(client);
    try {
      const result = await withJev(JEV_ANSWERS.uncertainAllow, () =>
        harness.runtime.process(
          request({ metadata: { command }, patterns: [command] }),
        ),
      );
      expect(client.prompts).toHaveLength(1);
      const prompt = promptTextOf(client);
      const system = systemTextOf(client);
      assertFits(result, prompt, system, V1_ADDED_CHARS);
      expect(calls.length).toBeGreaterThan(0);
      expect(prompt).toContain(NEWEST);
      expect(prompt).toContain(command);
      expect(prompt).toContain(SHORTENED_REASON);
      expect(harness.ctx.auditRecords[0]?.warnings).toContain(SHORTENED_REASON);
    } finally {
      await harness.runtime.dispose();
    }
  });

  test("a 15,000-character command that does not fit asks without calling the second model", async () => {
    const command = `echo ${"x".repeat(15_000 - 5)}`;
    const { client, calls } = v1Client(listedWindow(WINDOW));
    const harness = v1Run(client);
    try {
      const result = await withJev(JEV_ANSWERS.uncertainAllow, () =>
        harness.runtime.process(
          request({ metadata: { command }, patterns: [command] }),
        ),
      );
      expect(result).toMatchObject({
        kind: "escalate",
        reason: TOO_LONG,
        resolution: "reasoning-unavailable",
        reviewerModel: SECOND,
      });
      expect(calls.length).toBeGreaterThan(0);
      expect(client.prompts).toHaveLength(0);
      expect(client.creates).toHaveLength(0);
      expect(harness.ctx.auditRecords[0]?.reviewerModel).toBe(SECOND);
    } finally {
      await harness.runtime.dispose();
    }
  });

  test("onReviewerFailure deny turns that question into a denial", async () => {
    const command = `echo ${"x".repeat(15_000 - 5)}`;
    const { client } = v1Client(listedWindow(WINDOW));
    const harness = v1Run(client, {
      riskPolicy: { ...DEFAULT_RISK_POLICY, onReviewerFailure: "deny" },
    });
    try {
      const result = await withJev(JEV_ANSWERS.uncertainAllow, () =>
        harness.runtime.process(
          request({ metadata: { command }, patterns: [command] }),
        ),
      );
      expect(result).toMatchObject({ kind: "deny", reason: TOO_LONG });
    } finally {
      await harness.runtime.dispose();
    }
  });

  test("a failed lookup leaves the request as it is", async () => {
    const { client } = v1Client(async () => {
      throw new Error("list failed");
    });
    const harness = v1Run(client);
    try {
      const result = await withJev(JEV_ANSWERS.uncertainAllow, () =>
        harness.runtime.process(request()),
      );
      expect(result.kind).toBe("allow");
      expect(client.prompts).toHaveLength(1);
      const prompt = promptTextOf(client);
      expect(prompt).toContain(OLDEST);
      expect(prompt).toContain(NEWEST);
      expect(prompt).not.toContain(SHORTENED_REASON);
    } finally {
      await harness.runtime.dispose();
    }
  });

  test("System One's own decision makes no lookup", async () => {
    const { client, calls } = v1Client(listedWindow(WINDOW));
    const harness = v1Run(client);
    try {
      const result = await withJev(JEV_ANSWERS.cleanAllow, () =>
        harness.runtime.process(request()),
      );
      expect(result.kind).toBe("allow");
      expect(calls).toHaveLength(0);
      expect(client.prompts).toHaveLength(0);
    } finally {
      await harness.runtime.dispose();
    }
  });

  test("a hanging lookup ends and the second model still decides", async () => {
    const { client } = v1Client(() => new Promise<never>(() => {}));
    const harness = v1Run(client, { reviewBudgetMs: 20_000 });
    const actual = AbortSignal.timeout;
    const seen: number[] = [];
    const spy = spyOn(AbortSignal, "timeout").mockImplementation(
      (ms: number): AbortSignal => {
        seen.push(ms);
        return actual(ms);
      },
    );
    try {
      const result = await withJev(JEV_ANSWERS.uncertainAllow, () =>
        harness.runtime.process(request()),
      );
      expect(result.kind).toBe("allow");
      expect(client.prompts).toHaveLength(1);
      expect(seen.some((ms) => ms > 0 && ms <= 2_000)).toBe(true);
    } finally {
      spy.mockRestore();
      await harness.runtime.dispose();
    }
  }, 15_000);
});

describe("OpenCode 2 second reviewer window", () => {
  test("after a hand-over the prompt fits the second model's window", async () => {
    const command = "echo SECOND_REVIEW_COMMAND";
    const run = v2Run({}, { context: v2Context() });
    try {
      const result = await withJev(JEV_ANSWERS.uncertainAllow, () =>
        run.harness.start({
          budgetMs: 30_000,
          request: { metadata: { command }, patterns: [command] },
        }),
      );
      expect(run.harness.prompts).toHaveLength(1);
      const sent = run.harness.prompts[0];
      if (sent === undefined) throw new Error("no prompt sent");
      assertFits(result, sent.prompt, sent.system, V2_ADDED_CHARS);
      expect(sent.prompt).toContain(NEWEST);
      expect(sent.prompt).toContain(command);
      expect(sent.prompt).toContain(SHORTENED_REASON);
      expect(run.harness.audits[0]?.warnings).toContain(SHORTENED_REASON);
    } finally {
      await run.dispose();
    }
  });

  test("a 15,000-character command that does not fit asks without calling the second model", async () => {
    const command = `echo ${"x".repeat(15_000 - 5)}`;
    const run = v2Run({}, { context: v2Context() });
    try {
      const result = await withJev(JEV_ANSWERS.uncertainAllow, () =>
        run.harness.start({
          budgetMs: 30_000,
          request: { metadata: { command }, patterns: [command] },
        }),
      );
      expect(result).toMatchObject({
        kind: "escalate",
        reason: TOO_LONG,
        resolution: "reasoning-unavailable",
        reviewerModel: SECOND,
      });
      expect(run.harness.prompts).toHaveLength(0);
      expect(run.harness.created).toHaveLength(0);
      expect(run.harness.audits[0]?.reviewerModel).toBe(SECOND);
    } finally {
      await run.dispose();
    }
  });

  test("onReviewerFailure deny turns that question into a denial", async () => {
    const command = `echo ${"x".repeat(15_000 - 5)}`;
    const run = v2Run(
      { riskPolicy: { ...DEFAULT_RISK_POLICY, onReviewerFailure: "deny" } },
      { context: v2Context() },
    );
    try {
      const result = await withJev(JEV_ANSWERS.uncertainAllow, () =>
        run.harness.start({
          budgetMs: 30_000,
          request: { metadata: { command }, patterns: [command] },
        }),
      );
      expect(result).toMatchObject({ kind: "deny", reason: TOO_LONG });
      expect(run.harness.prompts).toHaveLength(0);
    } finally {
      await run.dispose();
    }
  });

  test("a live change of escalationMode counts when the request does not fit", async () => {
    const command = `echo ${"x".repeat(15_000 - 5)}`;
    const run = v2Run({ escalationMode: "manual" }, { context: v2Context() });
    try {
      for (const [escalationMode, kind] of [
        ["deny", "deny"],
        ["manual", "escalate"],
      ] as const) {
        const result = await withJev(JEV_ANSWERS.uncertainAllow, () =>
          run.harness.start({
            budgetMs: 30_000,
            request: { metadata: { command }, patterns: [command] },
            optionsConfig: config({
              model: JEV_MODEL,
              timeoutMs: 5_000,
              escalationReviewer: escalation(),
              escalationMode,
            }),
          }),
        );
        expect(result).toMatchObject({ kind, reason: TOO_LONG });
        expect(run.harness.prompts).toHaveLength(0);
      }
    } finally {
      await run.dispose();
    }
  });

  test("a failed lookup leaves the request as it is", async () => {
    const specs: readonly ModelSpec[] = [
      {
        model: SECOND,
        context: WINDOW,
        tools: true,
        variants: ["medium", "high"],
      },
    ];
    const run = v2Run(
      {},
      {
        specs,
        context: v2Context(),
        list: (call: number): unknown => {
          if (call === 1) throw new Error("list failed");
          return { data: catalogModels(specs) };
        },
      },
    );
    try {
      const result = await withJev(JEV_ANSWERS.uncertainAllow, () =>
        run.harness.start({ budgetMs: 30_000 }),
      );
      expect(result.kind).toBe("allow");
      expect(run.harness.prompts).toHaveLength(1);
      const sent = run.harness.prompts[0];
      if (sent === undefined) throw new Error("no prompt sent");
      expect(sent.prompt).toContain(OLDEST);
      expect(sent.prompt).toContain(NEWEST);
      expect(sent.prompt).not.toContain(SHORTENED_REASON);
    } finally {
      await run.dispose();
    }
  });

  test("System One's own decision makes no lookup", async () => {
    const run = v2Run({}, { context: v2Context() });
    try {
      const result = await withJev(JEV_ANSWERS.cleanAllow, () =>
        run.harness.start({ budgetMs: 30_000 }),
      );
      expect(result.kind).toBe("allow");
      expect(run.harness.modelLists()).toBe(0);
      expect(run.harness.prompts).toHaveLength(0);
    } finally {
      await run.dispose();
    }
  });

  test("one model list serves the lookup and the check", async () => {
    const run = v2Run({}, { context: v2Context() });
    try {
      const result = await withJev(JEV_ANSWERS.uncertainAllow, () =>
        run.harness.start({ budgetMs: 30_000 }),
      );
      expect(result.kind).toBe("allow");
      expect(run.harness.prompts).toHaveLength(1);
      expect(run.harness.modelLists()).toBe(1);
    } finally {
      await run.dispose();
    }
  });

  test("a list that never comes is a question inside the budget", async () => {
    const run = v2Run(
      {
        reviewBudgetMs: 20_000,
        escalationReviewer: escalation({ timeoutMs: 300 }),
      },
      {
        context: v2Context(),
        list: () => new Promise<never>(() => {}),
      },
    );
    try {
      const started = performance.now();
      const result = await withJev(JEV_ANSWERS.uncertainAllow, () =>
        run.harness.start({ budgetMs: 20_000 }),
      );
      expect(result).toMatchObject({
        kind: "escalate",
        resolution: "reasoning-unavailable",
      });
      expect(result.reason).toContain("timed out after 300 ms");
      expect(run.harness.modelLists()).toBe(1);
      expect(run.harness.prompts).toHaveLength(0);
      expect(performance.now() - started).toBeLessThan(20_000);
    } finally {
      await run.dispose();
    }
  }, 25_000);
});
