import { expect, spyOn, test } from "bun:test";
import type { PolicyRule } from "../src/kernel/reviewer-config.ts";
import {
  type LiveSettings,
  liveSettingsOf,
} from "../src/modules/config/models/live-keys.ts";
import { STEERING_ASK_MESSAGE } from "../src/modules/review/services/steering-gate.ts";
import { config } from "./helpers.ts";
import { until } from "./poll-until.ts";
import {
  AUTOMATION_CASES,
  AUTOMATION_REFUSAL,
  answer,
  apiInput,
  BALANCED,
  CONNECTION_REASON,
  DENY_MODE_CASES,
  DENY_ROUTE,
  FAILED_REVIEW_CONFIG,
  FAILED_REVIEW_RESULT,
  FAILURES,
  LIVE_REASON,
  NEVER_RULE,
  NOT_SHOWN,
  questionLifecycle,
  REVIEWER_SESSION_REFUSAL,
  reviewable,
  STRICT,
  UNCHECKED_RULES,
} from "./session-question-fixture.ts";

const { asking, held, quietErrors, release } = questionLifecycle();

test("live settings unreadable, lastPublished gives strict, startup permissive", async () => {
  quietErrors();
  const published = liveSettingsOf(
    config({
      sessionSteeringStrictness: "strict",
      audit: true,
      reviewBudgetMs: 5000,
    }),
  );
  const { host, harness } = await asking({
    config: { sessionSteeringStrictness: "permissive" },
    liveSettings: {
      current: (): LiveSettings => {
        throw new Error("live settings unreadable");
      },
      lastPublished: (): LiveSettings => published,
    },
  });
  const input = reviewable(harness);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.asserted).toHaveLength(1);
  expect(input).toMatchObject({ effect: "deny", message: LIVE_REASON });
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
});

test("live settings unreadable, lastPublished gives strict and escalationMode deny", async () => {
  quietErrors();
  const published = liveSettingsOf(
    config({
      sessionSteeringStrictness: "strict",
      escalationMode: "deny",
      audit: true,
      reviewBudgetMs: 5000,
    }),
  );
  const { host, harness } = await asking({
    config: {
      sessionSteeringStrictness: "permissive",
      escalationMode: "manual",
    },
    liveSettings: {
      current: (): LiveSettings => {
        throw new Error("live settings unreadable");
      },
      lastPublished: (): LiveSettings => published,
    },
  });
  const input = reviewable(harness);
  await harness.evaluate(input);
  expect(input).toMatchObject({ effect: "deny", message: LIVE_REASON });
  expect(host.asserted).toEqual([]);
  await until(
    async () => (await harness.records().catch(() => [])).length === 1,
    "the audit record",
  );
  const records = await harness.records();
  expect(records[0]).toMatchObject({ outcome: "deny" });
});

test("the reviewer's deny stays a deny in balanced", async () => {
  const { host, harness } = await asking({
    config: BALANCED,
    result: {
      kind: "deny",
      reason: "The reviewer denied it.",
      decisionSource: "llm-reviewer",
    },
  });
  const input = reviewable(harness);
  await harness.evaluate(input);
  expect(input).toMatchObject({
    effect: "deny",
    message: "The reviewer denied it.",
  });
  expect(host.asserted).toEqual([]);
  await until(
    async () => (await harness.records().catch(() => [])).length === 1,
    "the audit record",
  );
  const records = await harness.records();
  expect(records[0]?.outcome).toBe("deny");
  expect(records[0]?.resolution).toBeUndefined();
});

test("an enforced deny rule that matches denies in strict", async () => {
  const denyRule: PolicyRule = {
    id: "always-deny",
    source: "global",
    effect: "deny",
    reason: "rule says deny",
    when: { always: true },
  };
  const { host, harness } = await asking({
    config: {
      sessionSteeringStrictness: "strict",
      enforcementMode: "enforce",
      policyRules: [denyRule],
    },
  });
  const input = reviewable(harness);
  await harness.evaluate(input);
  expect(input).toMatchObject({ effect: "deny", message: DENY_ROUTE });
  expect(host.asserted).toEqual([]);
});

test.each(FAILURES)(
  "%s with an enforced deny rule is refused without a question",
  async (_name, more) => {
    quietErrors();
    for (const strictness of ["strict", "balanced"] as const) {
      const { host, harness } = await asking({
        ...more,
        config: {
          sessionSteeringStrictness: strictness,
          enforcementMode: "enforce",
          policyRules: [NEVER_RULE],
        },
      });
      const input = reviewable(harness);
      await harness.evaluate(input);
      expect(input).toMatchObject({
        effect: "deny",
        message: UNCHECKED_RULES,
      });
      expect(host.asserted).toEqual([]);
    }
  },
);

test.each(FAILURES)("%s with observe asks", async (_name, more, reason) => {
  quietErrors();
  for (const strictness of ["strict", "balanced"] as const) {
    const { host, harness } = await asking({
      ...more,
      config: {
        sessionSteeringStrictness: strictness,
        enforcementMode: "observe",
        policyRules: [NEVER_RULE],
      },
    });
    const input = reviewable(harness);
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    expect(host.asserted).toHaveLength(1);
    expect(input).toMatchObject({ effect: "deny", message: reason });
    await host.reply(answer(requestID, "once"));
    await work;
    expect(input.effect).toBe("allow");
  }
});

test("a deny rule that does not match leaves the question in strict", async () => {
  const { host, harness } = await asking({
    config: {
      sessionSteeringStrictness: "strict",
      enforcementMode: "enforce",
      policyRules: [NEVER_RULE],
    },
  });
  const input = reviewable(harness);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.asserted).toHaveLength(1);
  expect(input).toMatchObject({
    effect: "deny",
    message: STEERING_ASK_MESSAGE,
  });
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
});

test.each(DENY_MODE_CASES)(
  "escalationMode deny: $name",
  async ({ settings, more, reason }) => {
    const { host, harness } = await asking({ ...more, config: settings });
    const input = reviewable(harness);
    await harness.evaluate(input);
    expect(input).toMatchObject({ effect: "deny", message: reason });
    expect(host.asserted).toEqual([]);
    await until(
      async () => (await harness.records().catch(() => [])).length === 1,
      "the audit record",
    );
    const records = await harness.records();
    expect(records[0]).toMatchObject({ outcome: "deny" });
    expect(records[0]?.resolution).toBeUndefined();
  },
);

test("riskPolicy.onReviewerFailure deny refuses without a question", async () => {
  const { host, harness } = await asking({
    config: FAILED_REVIEW_CONFIG,
    result: FAILED_REVIEW_RESULT,
  });
  const input = reviewable(harness);
  await harness.evaluate(input);
  expect(input).toMatchObject({
    effect: "deny",
    message: "The reviewer failed.",
  });
  expect(host.asserted).toEqual([]);
});

test("riskPolicy.onReviewerFailure deny with connectionError asks", async () => {
  quietErrors();
  const { host, harness } = await asking({
    config: FAILED_REVIEW_CONFIG,
    connectionError: true,
  });
  const input = reviewable(harness);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.asserted).toHaveLength(1);
  expect(input).toMatchObject({
    effect: "deny",
    message: CONNECTION_REASON,
  });
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
});

test.each(AUTOMATION_CASES)(
  "source.messageID msg_aut_1_1: $name",
  async ({ settings, more, reason }) => {
    quietErrors();
    const { host, harness } = await asking({ ...more, config: settings });
    const input = reviewable(harness, { messageID: "msg_aut_1_1" });
    await harness.evaluate(input);
    const expected = `${reason}${AUTOMATION_REFUSAL}`;
    expect(input).toMatchObject({ effect: "deny", message: expected });
    expect(input.message?.split(AUTOMATION_REFUSAL)).toHaveLength(2);
    expect(host.asserted).toEqual([]);
  },
);

test("a reviewer session's failed request is denied", async () => {
  quietErrors();
  const { host, harness } = await asking({
    config: BALANCED,
    connectionError: true,
    owns: (id: string): boolean => id === "ses_main",
  });
  const input = reviewable(harness);
  await harness.evaluate(input);
  expect(input).toMatchObject({
    effect: "deny",
    message: REVIEWER_SESSION_REFUSAL,
  });
  expect(host.asserted).toEqual([]);
});

test("the review runs out of its total time", async () => {
  const budget = 41_234;
  const { host, harness } = await asking({
    config: BALANCED,
    budget,
    delay: held(),
  });
  const input = reviewable(harness);
  const realSetTimeout = globalThis.setTimeout;
  const expiries: Array<() => void> = [];
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((
    callback: TimerHandler,
    delay?: number,
    ...args: never[]
  ) => {
    if (delay !== budget) return realSetTimeout(callback, delay, ...args);
    expiries.push(callback as () => void);
    return 0 as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout);
  try {
    const work = harness.evaluate(input);
    await harness.started(1);
    expect(expiries).toHaveLength(1);
    expiries[0]?.();
    release();
    await work;
  } finally {
    timers.mockRestore();
  }
  expect(input).toMatchObject({
    effect: "deny",
    message: "Review was cancelled or its total deadline expired",
  });
  expect(host.asserted).toEqual([]);
});

test("the tool input changes while the question is open, then yes", async () => {
  const { host, harness } = await asking({ config: STRICT });
  const event = {
    sessionID: "ses_main",
    messageID: "msg_tool",
    id: "call_1",
    input: { code: "return 1" } as unknown,
  };
  harness.tool("execute.before", event);
  const input = apiInput(harness);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  event.input = { code: "return 2" };
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input).toMatchObject({
    effect: "deny",
    message: "Pending action changed during its review",
  });
});

test("a long script with a short body asks without a model", async () => {
  const { host, harness } = await asking({ config: BALANCED });
  const input = reviewable(harness, { code: "x".repeat(20_000) });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.asserted).toHaveLength(1);
  expect(input).toMatchObject({ effect: "deny", message: NOT_SHOWN });
  expect(harness.reviews()).toBe(0);
  await host.reply(answer(requestID, "reject"));
  await work;
});
