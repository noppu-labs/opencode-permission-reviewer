import { expect, test } from "bun:test";
import type { Strictness } from "../src/kernel/reviewer-config.ts";
import { SESSION_MODEL } from "../src/kernel/reviewer-config.ts";
import {
  type LiveSettings,
  liveSettingsOf,
} from "../src/modules/config/models/live-keys.ts";
import {
  STEERING_ASK_MESSAGE,
  STEERING_DENY_MESSAGE,
} from "../src/modules/review/services/steering-gate.ts";
import { config } from "./helpers.ts";
import { until } from "./poll-until.ts";
import {
  ALLOW_MEDIUM,
  answer,
  LIVE_REASON,
  MODEL_BODY,
  MODEL_RESOURCE,
  NOT_APPROVED,
  NOT_CLEAR,
  questionLifecycle,
  reviewable,
  STRICT,
  UNREADABLE,
} from "./session-question-fixture.ts";
import type { FixtureOptions } from "./v2-server-fixture.ts";

const { asking, held, quietErrors, release } = questionLifecycle();

const HOST_DENY = "Host denial";
const HOST_DENIED = { effect: "deny", message: HOST_DENY } as const;
const AUTOMATION_PATH = "/api/experimental/automation";
const AUTOMATION_BODY =
  '{"name":"x","trigger":{"type":"every","every":"1 hour"},"action":{"type":"prompt","prompt":"y"}}';

interface Resource {
  readonly resource: string;
  readonly body?: string | null;
}

const STEERING_RESOURCES: readonly Resource[] = [
  { resource: MODEL_RESOURCE, body: MODEL_BODY },
  { resource: "POST /api/session/ses_main/agent", body: '{"agent":"build"}' },
  { resource: "POST /api/session/ses_main/prompt", body: '{"text":"x"}' },
  { resource: "POST /api/session/ses_main/command", body: '{"text":"x"}' },
  { resource: "POST /api/session/ses_main/synthetic", body: '{"text":"x"}' },
  {
    resource: "POST /api/session/ses_main/form/form_1/reply",
    body: '{"answer":{"a":"b"}}',
  },
  { resource: "PATCH /api/session/ses_main", body: '{"metadata":{}}' },
  { resource: "DELETE /api/session/ses_main" },
  {
    resource: "PATCH /api/session/ses_main/inbox/msg_1",
    body: '{"delivery":"steer"}',
  },
  { resource: "DELETE /api/session/ses_main/inbox/msg_1" },
  { resource: "POST /api/session", body: '{"parentID":"ses_other"}' },
  { resource: `POST ${AUTOMATION_PATH}`, body: AUTOMATION_BODY },
  {
    resource: `PATCH ${AUTOMATION_PATH}/aut_1`,
    body: '{"trigger":{"type":"every","every":"1 hour"}}',
  },
  { resource: `POST ${AUTOMATION_PATH}/aut_1/run` },
  { resource: `POST ${AUTOMATION_PATH}/aut_1/resume` },
];

const NEAR_MISSES: readonly Resource[] = [
  { resource: "GET /api/session/ses_main/model" },
  { resource: "POST /api/session/ses_main/fork" },
  { resource: "POST /api/session/ses_main/compact" },
  { resource: "POST /api/session/ses_main/model/y" },
  { resource: "POST /api/session/ses_main/interrupt" },
  { resource: "GET /api/session/ses_main/inbox" },
  {
    resource: "PATCH /api/session/ses_main/inbox/x/y",
    body: '{"delivery":"steer"}',
  },
  {
    resource: "PATCH /api/session/ses_main",
    body: '{"title":"new title"}',
  },
  { resource: "POST /api/session", body: '{"parentID":"ses_main"}' },
  { resource: "GET /api/experimental/automation" },
  { resource: "DELETE /api/experimental/automation" },
  { resource: "GET /api/experimental/automation/aut_1" },
  { resource: "DELETE /api/experimental/automation/aut_1" },
  { resource: "POST /api/experimental/automations", body: AUTOMATION_BODY },
  {
    resource: "PATCH /api/experimental/automations/aut_1",
    body: '{"name":"x"}',
  },
  {
    resource: "POST /api/experimental/automation-other",
    body: AUTOMATION_BODY,
  },
  { resource: "POST /api/experimental/automation/aut_1/pause" },
];

/** Writes at or below the automation path that no entry of the table names. */
const AUTOMATION_WRITES: readonly Resource[] = [
  { resource: `PUT ${AUTOMATION_PATH}`, body: AUTOMATION_BODY },
  { resource: `PATCH ${AUTOMATION_PATH}`, body: '{"name":"x"}' },
  { resource: `PUT ${AUTOMATION_PATH}/aut_1`, body: '{"name":"x"}' },
  { resource: `POST ${AUTOMATION_PATH}/aut_1`, body: '{"name":"x"}' },
  {
    resource: `POST ${AUTOMATION_PATH}/aut_1/something`,
    body: '{"name":"x"}',
  },
  {
    resource: `PATCH ${AUTOMATION_PATH}/aut_1/something`,
    body: '{"name":"x"}',
  },
];

test.each(
  STEERING_RESOURCES.map(({ resource, body }) => [resource, body] as const),
)("strict: %s is asked about", async (resource, body) => {
  const entries: readonly {
    config: NonNullable<FixtureOptions["config"]>;
  }[] = [
    { config: STRICT },
    ...(resource === MODEL_RESOURCE
      ? [{ config: { ...STRICT, model: SESSION_MODEL } }]
      : []),
  ];
  for (const { config: settings } of entries) {
    for (const effect of ["allow", "ask"] as const) {
      const { host, harness } = await asking({ config: settings });
      const input = reviewable(harness, { effect, resource, body });
      const work = harness.evaluate(input);
      const requestID = await host.opened();
      expect(host.asserted).toHaveLength(1);
      expect(input).toMatchObject({
        effect: "deny",
        message: STEERING_ASK_MESSAGE,
      });
      expect(harness.reviews()).toBe(0);
      await host.reply(answer(requestID, "reject"));
      await work;
    }
  }
});

test("strict: a session change OpenCode's rules allow is asked about", async () => {
  const { host, harness } = await asking({ config: STRICT });
  const input = reviewable(harness, { effect: "allow" });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.asserted).toHaveLength(1);
  expect(input).toMatchObject({
    effect: "deny",
    message: STEERING_ASK_MESSAGE,
  });
  expect(harness.reviews()).toBe(0);
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
  expect(input.message).toBeUndefined();
});

test("strict: escalationMode deny denies a session change", async () => {
  const { host, harness } = await asking({
    config: { ...STRICT, escalationMode: "deny" },
  });
  const input = reviewable(harness, { effect: "allow" });
  await harness.evaluate(input);
  expect(host.asserted).toEqual([]);
  expect(harness.reviews()).toBe(0);
  expect(input).toMatchObject({
    effect: "deny",
    message: STEERING_DENY_MESSAGE,
  });
});

test("with no setting, a session change OpenCode's rules allow is reviewed", async () => {
  const { host, harness } = await asking({ config: {} });
  const input = reviewable(harness, { effect: "allow" });
  await harness.evaluate(input);
  expect(harness.reviews()).toBe(1);
  expect(input.effect).toBe("allow");
  expect(input.message).toBeUndefined();
  expect(host.asserted).toEqual([]);
});

test.each(["once", "reject"] as const)(
  "with no setting, a session change the reviewer allows with medium waits for the user and %s decides",
  async (reply) => {
    const { host, harness } = await asking({
      config: {},
      result: ALLOW_MEDIUM,
    });
    const input = reviewable(harness, { effect: "allow" });
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    expect(harness.reviews()).toBe(1);
    expect(host.asserted).toHaveLength(1);
    await host.delivered();
    expect(host.evaluated[0]).toMatchObject({
      effect: "ask",
      message: NOT_CLEAR,
    });
    expect(input).toMatchObject({ effect: "deny", message: NOT_CLEAR });
    await host.reply(answer(requestID, reply));
    await work;
    if (reply === "once") {
      expect(input.effect).toBe("allow");
      expect(input.message).toBeUndefined();
    } else {
      expect(input).toMatchObject({ effect: "deny", message: NOT_APPROVED });
    }
  },
);

test("with no setting, escalationMode deny denies a session change the reviewer allows with medium", async () => {
  const { host, harness } = await asking({
    config: { escalationMode: "deny" },
    result: ALLOW_MEDIUM,
  });
  const input = reviewable(harness, { effect: "allow" });
  await harness.evaluate(input);
  expect(harness.reviews()).toBe(1);
  expect(host.asserted).toEqual([]);
  expect(input).toMatchObject({ effect: "deny", message: NOT_CLEAR });
});

test("with no setting, escalationMode deny allows a session change the reviewer allows", async () => {
  const { host, harness } = await asking({
    config: { escalationMode: "deny" },
  });
  const input = reviewable(harness, { effect: "allow" });
  await harness.evaluate(input);
  expect(harness.reviews()).toBe(1);
  expect(host.asserted).toEqual([]);
  expect(input.effect).toBe("allow");
  expect(input.message).toBeUndefined();
});

const STRICTNESSES: readonly Strictness[] = [
  "strict",
  "balanced",
  "permissive",
];

test.each(
  AUTOMATION_WRITES.map(({ resource, body }) => [resource, body] as const),
)(
  "strict: %s is asked about as an automation update",
  async (resource, body) => {
    const { host, harness } = await asking({ config: STRICT });
    const input = reviewable(harness, { effect: "allow", resource, body });
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    expect(host.asserted).toHaveLength(1);
    expect(input).toMatchObject({
      effect: "deny",
      message: STEERING_ASK_MESSAGE,
    });
    expect(harness.reviews()).toBe(0);
    await host.reply(answer(requestID, "once"));
    await work;
    expect(input.effect).toBe("allow");
  },
);

test("a host denial stays", async () => {
  for (const strictness of STRICTNESSES) {
    const { host, harness } = await asking({
      config: { sessionSteeringStrictness: strictness },
    });
    const input = reviewable(harness, { effect: "deny" });
    input.message = HOST_DENY;
    await harness.evaluate(input);
    expect(input).toMatchObject(HOST_DENIED);
    expect(host.asserted).toEqual([]);
    expect(harness.reviews()).toBe(0);
    await expect(harness.records()).rejects.toThrow("ENOENT");
  }
});

test("near misses stay as they are", async () => {
  const { host, harness } = await asking({ config: STRICT });
  for (const { resource, body } of NEAR_MISSES) {
    const input = reviewable(harness, { effect: "allow", resource, body });
    await harness.evaluate(input);
    expect(input.effect).toBe("allow");
    expect(input.message).toBeUndefined();
  }
  expect(host.asserted).toEqual([]);
  expect(harness.reviews()).toBe(0);
});

test("one matching resource among several", async () => {
  const { host, harness } = await asking({ config: STRICT });
  const resources = [
    "GET /api/session/ses_main",
    "POST /api/session/ses_main/prompt",
    "GET /api/info",
  ];
  const input = reviewable(harness, {
    effect: "allow",
    resource: resources[1],
    body: '{"text":"x"}',
  });
  Reflect.set(input, "resources", resources);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.asserted).toHaveLength(1);
  expect(host.asserted[0]?.resources).toEqual(resources);
  expect(input).toMatchObject({
    effect: "deny",
    message: STEERING_ASK_MESSAGE,
  });
  expect(harness.reviews()).toBe(0);
  await host.reply(answer(requestID, "reject"));
  await work;
});

test("in balanced a default allow is reviewed", async () => {
  const { host, harness } = await asking({
    config: {
      model: "fixture/reviewer",
      sessionSteeringStrictness: "balanced",
    },
  });
  const input = reviewable(harness, { effect: "allow" });
  await harness.evaluate(input);
  expect(harness.reviews()).toBe(1);
  expect(input.effect).toBe("allow");
  expect(input.message).toBeUndefined();
  expect(host.asserted).toEqual([]);
  await until(
    async () => (await harness.records().catch(() => [])).length === 1,
    "the audit record",
  );
  const records = await harness.records();
  expect(records[0]).toMatchObject({
    outcome: "allow",
    userAuthorization: "high",
  });
});

test("the reviewer allows with medium in permissive", async () => {
  const { host, harness } = await asking({
    config: { sessionSteeringStrictness: "permissive" },
    result: ALLOW_MEDIUM,
  });
  const input = reviewable(harness, { effect: "allow" });
  await harness.evaluate(input);
  expect(harness.reviews()).toBe(1);
  expect(input.effect).toBe("allow");
  expect(input.message).toBeUndefined();
  expect(host.asserted).toEqual([]);
});

test("lost event stream", async () => {
  quietErrors();
  for (const strictness of STRICTNESSES) {
    const { host, harness } = await asking({
      config: { sessionSteeringStrictness: strictness },
    });
    harness.failEvents(new Error("stream reset"));
    await until(
      async () =>
        (await harness.rpc.status()).eventConnection === "unavailable",
      "the lost event stream",
    );
    const input = reviewable(harness, { effect: "allow" });
    await harness.evaluate(input);
    expect(input).toMatchObject({
      effect: "deny",
      message: "Reviewer host event connection is unavailable",
    });
    expect(host.asserted).toEqual([]);
    expect(harness.reviews()).toBe(0);
    await expect(harness.records()).rejects.toThrow("ENOENT");
  }
});

test("after dispose()", async () => {
  for (const strictness of STRICTNESSES) {
    const { host, harness } = await asking({
      config: { sessionSteeringStrictness: strictness },
    });
    await harness.dispose();
    const input = reviewable(harness, { effect: "allow" });
    await harness.evaluate(input);
    expect(input).toMatchObject({
      effect: "deny",
      message: "Reviewer is shutting down",
    });
    expect(host.asserted).toEqual([]);
    expect(harness.reviews()).toBe(0);
    await expect(harness.records()).rejects.toThrow("ENOENT");
  }
});

test("32 reviews held, then one more", async () => {
  for (const strictness of STRICTNESSES) {
    const { host, harness } = await asking({
      config: { sessionSteeringStrictness: strictness },
      delay: held(),
    });
    const works = Array.from({ length: 32 }, () =>
      harness.evaluate(harness.input()),
    );
    await harness.started(32);
    const input = reviewable(harness, { effect: "allow" });
    await harness.evaluate(input);
    expect(input).toMatchObject({
      effect: "deny",
      message: "Reviewer concurrency limit reached",
    });
    expect(host.asserted).toEqual([]);
    expect(harness.reviews()).toBe(32);
    await until(
      async () => (await harness.records().catch(() => [])).length === 1,
      "the overload record",
    );
    const records = await harness.records();
    expect(records[0]).toMatchObject({
      outcome: "deny",
      reason: "Reviewer concurrency limit reached",
    });
    release();
    await Promise.all(works);
  }
});

test("strict takes effect from the next request", async () => {
  let strictness: Strictness = "balanced";
  const base = liveSettingsOf(
    config({
      model: "fixture/reviewer",
      sessionSteeringStrictness: "balanced",
      audit: true,
      reviewBudgetMs: 5000,
    }),
  );
  const { host, harness } = await asking({
    config: { model: "fixture/reviewer" },
    liveSettings: {
      current: (): LiveSettings => ({
        ...base,
        sessionSteeringStrictness: strictness,
      }),
    },
    delay: held(),
  });
  const first = reviewable(harness, { effect: "allow" });
  const firstWork = harness.evaluate(first);
  await harness.started(1);
  strictness = "strict";
  release();
  await firstWork;
  expect(first.effect).toBe("allow");
  expect(first.message).toBeUndefined();
  expect(host.asserted).toEqual([]);
  expect(harness.reviews()).toBe(1);
  const second = reviewable(harness, { effect: "allow" });
  const secondWork = harness.evaluate(second);
  const requestID = await host.opened();
  expect(second).toMatchObject({
    effect: "deny",
    message: STEERING_ASK_MESSAGE,
  });
  expect(host.asserted).toHaveLength(1);
  await host.reply(answer(requestID, "reject"));
  await secondWork;
});

test("a live escalationMode change from manual to deny and back changes steering answers", async () => {
  const base = liveSettingsOf(
    config({
      model: "fixture/reviewer",
      sessionSteeringStrictness: "strict",
      audit: true,
      reviewBudgetMs: 5000,
    }),
  );
  let mode: "manual" | "deny" = "manual";
  const { host, harness } = await asking({
    config: STRICT,
    liveSettings: {
      current: (): LiveSettings => ({ ...base, escalationMode: mode }),
    },
  });
  for (const { resource, body } of STEERING_RESOURCES) {
    const input = reviewable(harness, { effect: "allow", resource, body });
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    expect(input).toMatchObject({
      effect: "deny",
      message: STEERING_ASK_MESSAGE,
    });
    await host.reply(answer(requestID, "once"));
    await work;
    expect(input.effect).toBe("allow");
  }
  const askedBeforeDeny = host.asserted.length;
  mode = "deny";
  for (const { resource, body } of STEERING_RESOURCES) {
    const input = reviewable(harness, { effect: "allow", resource, body });
    await harness.evaluate(input);
    expect(input).toMatchObject({
      effect: "deny",
      message: STEERING_DENY_MESSAGE,
    });
    expect(host.asserted).toHaveLength(askedBeforeDeny);
    expect(harness.reviews()).toBe(0);
  }
  mode = "manual";
  for (const { resource, body } of STEERING_RESOURCES) {
    const input = reviewable(harness, { effect: "allow", resource, body });
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    expect(input).toMatchObject({
      effect: "deny",
      message: STEERING_ASK_MESSAGE,
    });
    await host.reply(answer(requestID, "reject"));
    await work;
  }
  expect(harness.reviews()).toBe(0);
});

test("when the live config cannot be read the startup escalationMode decides steering", async () => {
  quietErrors();
  const { host, harness } = await asking({
    config: { ...STRICT, escalationMode: "deny" },
    liveSettings: UNREADABLE,
  });
  const input = reviewable(harness, { effect: "allow" });
  await harness.evaluate(input);
  expect(input).toMatchObject({ effect: "deny", message: LIVE_REASON });
  expect(host.asserted).toEqual([]);
  expect(harness.reviews()).toBe(0);
  await until(
    async () => (await harness.records().catch(() => [])).length === 1,
    "the audit record",
  );
  const records = await harness.records();
  expect(records[0]).toMatchObject({ outcome: "deny", reason: LIVE_REASON });
});

test.each(
  STEERING_RESOURCES.map(({ resource, body }) => [resource, body] as const),
)(
  "escalationMode deny: %s is denied without a question",
  async (resource, body) => {
    for (const effect of ["allow", "ask"] as const) {
      const { host, harness } = await asking({
        config: { ...STRICT, escalationMode: "deny" },
      });
      const input = reviewable(harness, { effect, resource, body });
      await harness.evaluate(input);
      expect(input).toMatchObject({
        effect: "deny",
        message: STEERING_DENY_MESSAGE,
      });
      expect(host.asserted).toEqual([]);
      expect(harness.reviews()).toBe(0);
      await until(
        async () => (await harness.records().catch(() => [])).length === 1,
        "the audit record",
      );
      const records = await harness.records();
      expect(records[0]).toMatchObject({
        outcome: "deny",
        reason: STEERING_DENY_MESSAGE,
      });
      expect(records[0]?.resolution).toBeUndefined();
    }
  },
);

test("a host deny with escalationMode deny stays", async () => {
  const { host, harness } = await asking({
    config: { ...STRICT, escalationMode: "deny" },
  });
  for (const { resource, body } of STEERING_RESOURCES) {
    const input = reviewable(harness, { effect: "deny", resource, body });
    input.message = HOST_DENY;
    await harness.evaluate(input);
    expect(input).toMatchObject(HOST_DENIED);
  }
  expect(host.asserted).toEqual([]);
  expect(harness.reviews()).toBe(0);
  await expect(harness.records()).rejects.toThrow("ENOENT");
});

test("near misses with ask are reviewed", async () => {
  const { host, harness } = await asking({ config: STRICT });
  let count = 0;
  for (const { resource, body } of NEAR_MISSES) {
    const input = reviewable(harness, { effect: "ask", resource, body });
    await harness.evaluate(input);
    count += 1;
    expect(input.effect).toBe("allow");
    expect(input.message).toBeUndefined();
    expect(harness.reviews()).toBe(count);
  }
  expect(host.asserted).toEqual([]);
});

test("a steering address under another action stays allow", async () => {
  const { host, harness } = await asking({ config: STRICT });
  const input = reviewable(harness, { effect: "allow" });
  Reflect.set(input, "action", "shell");
  await harness.evaluate(input);
  expect(input.effect).toBe("allow");
  expect(input.message).toBeUndefined();
  expect(host.asserted).toEqual([]);
  expect(harness.reviews()).toBe(0);
});
