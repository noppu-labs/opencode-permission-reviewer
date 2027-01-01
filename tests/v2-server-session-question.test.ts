import { expect, test } from "bun:test";
import { STEERING_ASK_MESSAGE } from "../src/modules/review/services/steering-gate.ts";
import type { ReviewUiStatus } from "../src/modules/status/models/ui-protocol.ts";
import { until } from "./poll-until.ts";
import {
  answer,
  BALANCED,
  ESCALATIONS,
  MODEL_RESOURCE,
  metadata,
  NOT_APPROVED,
  ORDINARY,
  questionLifecycle,
  reviewable,
  STRICT,
  UUID,
} from "./session-question-fixture.ts";

const { asking, quietErrors } = questionLifecycle();

test("what the question holds", async () => {
  const { host, harness } = await asking({ config: STRICT });
  const input = reviewable(harness);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.asserted[0] as unknown).toEqual({
    sessionID: "ses_main",
    agent: "build",
    action: "opencode_api",
    resources: [MODEL_RESOURCE],
    source: input.source,
    metadata: {
      ...input.metadata,
      required: true,
      sessionQuestion: expect.stringMatching(UUID),
    },
  });
  expect(metadata(host.asserted[0])).not.toHaveProperty("command");
  expect(metadata(host.asserted[0])).not.toHaveProperty("brakeQuestion");
  await host.reply(answer(requestID, "reject"));
  await work;
});

test("what the hook makes of it", async () => {
  for (const ruled of ["ask", "allow"] as const) {
    const { host, harness } = await asking({ config: STRICT });
    host.ruled = ruled;
    const input = reviewable(harness);
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    await host.delivered();
    expect(host.evaluated).toHaveLength(1);
    expect(host.evaluated[0]).toMatchObject({
      effect: "ask",
      message: STEERING_ASK_MESSAGE,
    });
    expect(harness.reviews()).toBe(0);
    await host.reply(answer(requestID, "reject"));
    await work;
  }
});

test.each(["once", "always"] as const)(
  "yes with %s allows and keeps one record from when the question opened",
  async (replyDecision) => {
    const statuses: ReviewUiStatus[] = [];
    const { host, harness } = await asking({
      config: STRICT,
      emit: async (_name: string, payload: unknown): Promise<void> => {
        statuses.push((payload as { status: ReviewUiStatus }).status);
      },
    });
    const input = reviewable(harness);
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    await until(
      async () => (await harness.records().catch(() => [])).length > 0,
      "the audit record",
    );
    const records = await harness.records();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      outcome: "escalate",
      resolution: "session-question",
      decisionSource: "deterministic-policy",
      application: "human-pending",
    });
    await until(
      () => statuses.some(({ phase }) => phase === "manual"),
      "the manual status",
    );
    expect(statuses.find(({ phase }) => phase === "manual")).toMatchObject({
      phase: "manual",
      resolution: "session-question",
    });
    await host.reply(answer(requestID, replyDecision));
    await work;
    expect(input.effect).toBe("allow");
    expect(input.message).toBeUndefined();
    await harness.dispose();
    expect(await harness.records()).toHaveLength(1);
  },
);

test.each([
  [undefined, NOT_APPROVED],
  ["use b", `${NOT_APPROVED} use b`],
])(
  "no with the text %p refuses with the session text",
  async (text, message) => {
    const { host, harness } = await asking({ config: STRICT });
    const input = reviewable(harness);
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    await host.reply(answer(requestID, "reject", text));
    await work;
    expect(input).toMatchObject({ effect: "deny", message });
  },
);

test.each(ESCALATIONS)(
  "each escalation asks: $name",
  async ({ more, options, reason, reviews }) => {
    quietErrors();
    const { host, harness } = await asking({
      ...more,
      config: { ...BALANCED, ...more?.config },
    });
    const input = reviewable(harness, options);
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    expect(host.asserted).toHaveLength(1);
    expect(host.evaluated[0]).toMatchObject({
      effect: "ask",
      message: reason,
    });
    expect(input).toMatchObject({ effect: "deny", message: reason });
    expect(harness.reviews()).toBe(reviews);
    await host.reply(answer(requestID, "once"));
    await work;
    expect(input.effect).toBe("allow");
    expect(input.message).toBeUndefined();
  },
);

test.each(ORDINARY)(
  "permissive leaves an ordinary ask: $name",
  async ({ more, options, reason }) => {
    quietErrors();
    const { host, harness } = await asking({
      ...more,
      config: { ...more?.config, sessionSteeringStrictness: "permissive" },
    });
    const input = reviewable(harness, options);
    await harness.evaluate(input);
    expect(input).toMatchObject({ effect: "ask", message: reason });
    expect(host.asserted).toEqual([]);
    await until(
      async () => (await harness.records().catch(() => [])).length > 0,
      "the audit record",
    );
    const records = await harness.records();
    expect(records[0]?.resolution).not.toBe("session-question");
  },
);

test("a 2,000 character reason is shortened in the question and kept in the audit record", async () => {
  const reason = "x".repeat(2_000);
  const { host, harness } = await asking({
    config: BALANCED,
    result: { kind: "escalate", reason, decisionSource: "llm-reviewer" },
  });
  const input = reviewable(harness);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  const shown = host.evaluated[0]?.message ?? "";
  expect(shown.length).toBeLessThanOrEqual(300);
  expect(shown).not.toContain("\n");
  expect(shown.endsWith("…")).toBe(true);
  await until(
    async () => (await harness.records().catch(() => [])).length > 0,
    "the audit record",
  );
  const records = await harness.records();
  expect(records[0]?.reason).toBe(reason);
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
});
