import { expect, spyOn, test } from "bun:test";
import { createV2ReviewerBackend } from "../src/adapters/opencode/v2/backend-factory.ts";
import type { Context } from "../src/adapters/opencode/v2/server-state.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import { config } from "./helpers.ts";
import {
  cleanUpV2ReviewFixtures,
  returns,
  v2ReviewFixture,
} from "./v2-review-fixture.ts";

cleanUpV2ReviewFixtures();

const V2_ADDED_CHARS = 1_500;

test("the next review asks for the model list again", async () => {
  const run = v2ReviewFixture();
  let lists = 0;
  run.stubs["model.list"] = async (): Promise<unknown> => {
    lists += 1;
    return {
      data: [
        {
          providerID: "fixture",
          id: "reviewer",
          capabilities: { tools: true },
          variants: [{ id: "max" }],
          limit: { context: 16_000, output: 1000 },
        },
      ],
    };
  };
  const first = new ReviewAttempt("generation_fixture", 5_000);
  try {
    expect(await run.modelFacts(first)).toEqual({
      listed: true,
      contextTokens: 16_000,
      addedChars: V2_ADDED_CHARS,
      tools: true,
      variants: ["max"],
    });
    expect((await run.review(first)).kind).toBe("allow");
    expect(lists).toBe(1);
    const second = new ReviewAttempt("generation_fixture", 5_000);
    try {
      expect((await run.review(second)).kind).toBe("allow");
      expect(lists).toBe(2);
    } finally {
      second.close("finished");
    }
  } finally {
    first.close("finished");
  }
});

test("a System One model makes no lookup", async () => {
  const backend = createV2ReviewerBackend(
    {} as Context,
    config({ model: "opencode/jev-1.13-free" }),
  );
  expect(backend.modelFacts).toBeUndefined();
  await backend.dispose();
});

test("modelFacts asks at the isolated directory", async () => {
  const run = v2ReviewFixture();
  run.stubs["model.list"] = returns({
    data: [
      {
        providerID: "fixture",
        id: "reviewer",
        capabilities: { tools: true },
        variants: [{ id: "max" }],
        limit: { context: 16_000, output: 1000 },
      },
    ],
  });
  expect(await run.modelFacts()).toEqual({
    listed: true,
    contextTokens: 16_000,
    addedChars: V2_ADDED_CHARS,
    tools: true,
    variants: ["max"],
  });
  const modelList = run.calls.find(([name]) => name === "model.list");
  const location = (
    modelList?.[1] as { location?: { directory?: string } } | undefined
  )?.location?.directory;
  expect(location).toBeString();
  expect(location).not.toBe("/workspace/operational");
  for (const [name, input] of run.calls) {
    if (name === "plugin.list" || name === "mcp.list")
      expect(
        (input as { location?: { directory?: string } }).location?.directory,
      ).toBe(location);
  }
});

test("modelFacts does not take another provider with the same model ID", async () => {
  const run = v2ReviewFixture();
  run.stubs["model.list"] = returns({
    data: [
      {
        providerID: "other",
        id: "reviewer",
        capabilities: { tools: true },
        variants: [{ id: "max" }],
        limit: { context: 32_000, output: 1000 },
      },
      {
        providerID: "fixture",
        id: "reviewer",
        capabilities: { tools: true },
        variants: [{ id: "max" }],
        limit: { context: 16_000, output: 1000 },
      },
    ],
  });
  expect(await run.modelFacts()).toEqual({
    listed: true,
    contextTokens: 16_000,
    addedChars: V2_ADDED_CHARS,
    tools: true,
    variants: ["max"],
  });
});

test("modelFacts uses the smaller input limit", async () => {
  const run = v2ReviewFixture();
  for (const [input, expected] of [
    [10_000, 10_000],
    [0, 64_000],
  ] as const) {
    run.stubs["model.list"] = returns({
      data: [
        {
          providerID: "fixture",
          id: "reviewer",
          capabilities: { tools: true },
          variants: [{ id: "max" }],
          limit: { context: 64_000, input, output: 1000 },
        },
      ],
    });
    expect(await run.modelFacts()).toEqual({
      listed: true,
      contextTokens: expected,
      addedChars: V2_ADDED_CHARS,
      tools: true,
      variants: ["max"],
    });
  }
});

test("modelFacts ends at its time limit", async () => {
  const run = v2ReviewFixture();
  run.stubs["model.list"] = (): Promise<never> => new Promise(() => {});
  let now = 0;
  const attempt = new ReviewAttempt("generation_fixture", 60_000, () => now);
  now = 60_000 - 405;
  const actual = AbortSignal.timeout;
  const seen: number[] = [];
  const spy = spyOn(AbortSignal, "timeout").mockImplementation(
    (ms: number): AbortSignal => {
      seen.push(ms);
      return actual(ms);
    },
  );
  try {
    const started = performance.now();
    expect(await run.modelFacts(attempt)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(seen).toContain(40);
    for (const ms of seen) expect(Number.isInteger(ms)).toBe(true);
  } finally {
    spy.mockRestore();
    attempt.close("finished");
  }
});

test("modelFacts for a model that is not listed", async () => {
  const run = v2ReviewFixture();
  run.stubs["model.list"] = returns({
    data: [
      {
        providerID: "fixture",
        id: "other",
        capabilities: { tools: true },
        variants: [],
        limit: { context: 16_000, output: 1000 },
      },
    ],
  });
  expect(await run.modelFacts()).toEqual({ listed: false });
});

test("modelFacts for a failing list", async () => {
  const run = v2ReviewFixture();
  run.stubs["model.list"] = (): Promise<never> =>
    Promise.reject(new Error("model list failed"));
  expect(await run.modelFacts()).toBeUndefined();
});
