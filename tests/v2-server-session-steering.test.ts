import { expect, test } from "bun:test";
import { SESSION_MODEL } from "../src/kernel/reviewer-config.ts";
import {
  type LiveSettings,
  liveSettingsOf,
} from "../src/modules/config/models/live-keys.ts";
import { config } from "./helpers.ts";
import { until } from "./poll-until.ts";
import {
  type Input,
  lifecycle,
  type ServerFixture,
} from "./v2-server-fixture.ts";

const { start, quietErrors } = lifecycle();

const ASK_MESSAGE =
  "This request changes a session or an automation, so the user decides. Use the opencode.session or automation tools instead.";
const DENY_MESSAGE =
  'This request changes a session or an automation, and escalationMode is "deny", so it is denied. Use the opencode.session or automation tools instead.';

const STEERING_RESOURCES = [
  "POST /api/session/ses_main/model",
  "POST /api/session/ses_main/agent",
  "POST /api/session/ses_main/prompt",
  "POST /api/session/ses_main/command",
  "POST /api/session/ses_main/synthetic",
  "POST /api/session/ses_main/form/form_1/reply",
] as const;

const NEAR_MISSES = [
  "GET /api/session/ses_main/model",
  "POST /api/session",
  "POST /api/session/ses_main/fork",
  "POST /api/session/ses_main/compact",
  "POST /api/session/ses_main/model/y",
] as const;

const AUTOMATION_PATHS = [
  "/api/experimental/automation",
  "/api/experimental/automation/aut_1",
  "/api/experimental/automation/aut_1/run",
  "/api/experimental/automation/aut_1/resume",
  "/api/experimental/automation/aut_1/pause",
] as const;

const AUTOMATION_RESOURCES = AUTOMATION_PATHS.flatMap((path) => [
  `POST ${path}`,
  `PATCH ${path}`,
]);

const AUTOMATION_NEAR_MISSES = [
  "GET /api/experimental/automation",
  "DELETE /api/experimental/automation",
  "GET /api/experimental/automation/aut_1",
  "DELETE /api/experimental/automation/aut_1",
  "POST /api/experimental/automations",
  "PATCH /api/experimental/automations/aut_1",
  "POST /api/experimental/automation-other",
  "PUT /api/experimental/automation",
] as const;

function steeringInput(
  harness: ServerFixture,
  resource: string,
  effect: "allow" | "ask" | "deny",
  action = "opencode_api",
): Input {
  return {
    ...harness.input(),
    action,
    resources: [resource],
    metadata: {},
    effect,
  };
}

async function expectNoReviewOutput(harness: ServerFixture): Promise<void> {
  expect(harness.reviews()).toBe(0);
  expect(await harness.rpc.status()).toMatchObject({
    pending: 0,
    revision: 0,
  });
  expect((await harness.rpc.snapshot()).reviews).toEqual([]);
  await expect(harness.records()).rejects.toThrow("ENOENT");
}

test("allows to steer a session ask with the steering message and start no review", async () => {
  const harness = await start({ config: { model: SESSION_MODEL } });
  const inputs = STEERING_RESOURCES.map((resource) =>
    steeringInput(harness, resource, "allow"),
  );
  for (const input of inputs) await harness.evaluate(input);
  for (const input of inputs)
    expect(input).toMatchObject({
      effect: "ask",
      message: ASK_MESSAGE,
    });
  await expectNoReviewOutput(harness);
});

test("asks to steer a session keep asking with the steering message and start no review", async () => {
  const harness = await start({ config: { model: SESSION_MODEL } });
  const inputs = STEERING_RESOURCES.map((resource) =>
    steeringInput(harness, resource, "ask"),
  );
  for (const input of inputs) await harness.evaluate(input);
  for (const input of inputs)
    expect(input).toMatchObject({
      effect: "ask",
      message: ASK_MESSAGE,
    });
  await expectNoReviewOutput(harness);
});

test("denies to steer a session stay denied and start no review", async () => {
  const harness = await start({ config: { model: SESSION_MODEL } });
  const inputs = STEERING_RESOURCES.map((resource) => ({
    ...steeringInput(harness, resource, "deny"),
    message: "Host denial",
  }));
  for (const input of inputs) await harness.evaluate(input);
  for (const input of inputs) {
    expect(input.effect).toBe("deny");
    expect(input.message).toBe("Host denial");
  }
  await expectNoReviewOutput(harness);
});

test("near misses and another action stay on the normal review path", async () => {
  const harness = await start({ config: { model: SESSION_MODEL } });
  const nearMisses = [...NEAR_MISSES, ...AUTOMATION_NEAR_MISSES];
  const allows = [
    ...nearMisses.map((resource) => steeringInput(harness, resource, "allow")),
    steeringInput(harness, STEERING_RESOURCES[0], "allow", "shell"),
  ];
  for (const input of allows) await harness.evaluate(input);
  for (const input of allows) {
    expect(input.effect).toBe("allow");
    expect(input.message).toBeUndefined();
  }
  expect(harness.reviews()).toBe(0);
  const asks = [
    ...nearMisses.map((resource) => steeringInput(harness, resource, "ask")),
    steeringInput(harness, STEERING_RESOURCES[0], "ask", "shell"),
  ];
  for (const input of asks) {
    await harness.evaluate(input);
    expect(input.effect).toBe("ask");
    expect(input.message).not.toBe(ASK_MESSAGE);
  }
  await until(
    async () =>
      (await harness.records().catch(() => [])).length === asks.length,
    "the near-miss audit records",
  );
  expect(harness.reviews()).toBe(0);
});

test("one matching resource among several steers the request", async () => {
  const harness = await start({ config: { model: SESSION_MODEL } });
  const input: Input = {
    ...harness.input(),
    action: "opencode_api",
    resources: [
      "GET /api/session/ses_main",
      "POST /api/session/ses_main/prompt",
      "GET /api/info",
    ],
    metadata: {},
    effect: "allow",
  };
  await harness.evaluate(input);
  expect(input).toMatchObject({ effect: "ask", message: ASK_MESSAGE });
  await expectNoReviewOutput(harness);
});

test("a fixed reviewer model leaves steering requests on the normal review path", async () => {
  const harness = await start({ config: { model: "fixture/reviewer" } });
  const allowed = steeringInput(harness, STEERING_RESOURCES[0], "allow");
  await harness.evaluate(allowed);
  expect(allowed.effect).toBe("allow");
  expect(allowed.message).toBeUndefined();
  const denied = {
    ...steeringInput(harness, STEERING_RESOURCES[0], "deny"),
    message: "Host denial",
  };
  await harness.evaluate(denied);
  expect(denied).toMatchObject({ effect: "deny", message: "Host denial" });
  expect(harness.reviews()).toBe(0);
  harness.tool("execute.before", {
    sessionID: "ses_main",
    messageID: "msg_tool",
    id: "call_asked",
    input: { code: "return 1" },
  });
  const asked = {
    ...steeringInput(harness, STEERING_RESOURCES[0], "ask"),
    source: { type: "tool" as const, messageID: "msg_tool", id: "call_asked" },
  };
  await harness.evaluate(asked);
  expect(harness.reviews()).toBe(1);
  expect(asked.effect).toBe("allow");
  expect(asked.message).toBeUndefined();
});

test("session steering still asks while the reviewer shuts down or has lost the event stream", async () => {
  quietErrors();
  const harness = await start({ config: { model: SESSION_MODEL } });
  harness.failEvents(new Error("stream reset"));
  await until(
    async () => (await harness.rpc.status()).eventConnection === "unavailable",
    "the lost event stream",
  );
  const lost = steeringInput(harness, STEERING_RESOURCES[0], "allow");
  await harness.evaluate(lost);
  expect(lost).toMatchObject({ effect: "ask", message: ASK_MESSAGE });
  await harness.dispose();
  const closed = steeringInput(harness, STEERING_RESOURCES[0], "allow");
  await harness.evaluate(closed);
  expect(closed).toMatchObject({ effect: "ask", message: ASK_MESSAGE });
  await expectNoReviewOutput(harness);
});

test("when the live config cannot be read the startup model decides steering", async () => {
  const unreadableLiveSettings = {
    current: (): LiveSettings => {
      throw new Error("live settings unreadable");
    },
  };
  const following = await start({
    config: { model: SESSION_MODEL },
    liveSettings: unreadableLiveSettings,
  });
  const steering = steeringInput(following, STEERING_RESOURCES[0], "allow");
  await following.evaluate(steering);
  expect(steering).toMatchObject({ effect: "ask", message: ASK_MESSAGE });
  expect(following.reviews()).toBe(0);
  expect((await following.rpc.snapshot()).reviews).toEqual([]);
  await expect(following.records()).rejects.toThrow("ENOENT");
  const fixed = await start({
    config: { model: "fixture/reviewer" },
    liveSettings: unreadableLiveSettings,
  });
  const plain = steeringInput(fixed, STEERING_RESOURCES[0], "allow");
  await fixed.evaluate(plain);
  expect(plain.effect).toBe("allow");
  expect(plain.message).toBeUndefined();
  expect(fixed.reviews()).toBe(0);
});

test("automation allows become asks with the automation message and start no review", async () => {
  const harness = await start({ config: { model: SESSION_MODEL } });
  const inputs = AUTOMATION_RESOURCES.map((resource) =>
    steeringInput(harness, resource, "allow"),
  );
  for (const input of inputs) await harness.evaluate(input);
  for (const input of inputs)
    expect(input).toMatchObject({ effect: "ask", message: ASK_MESSAGE });
  await expectNoReviewOutput(harness);
});

test("automation asks keep asking with the automation message and start no review", async () => {
  const harness = await start({ config: { model: SESSION_MODEL } });
  const inputs = AUTOMATION_RESOURCES.map((resource) =>
    steeringInput(harness, resource, "ask"),
  );
  for (const input of inputs) await harness.evaluate(input);
  for (const input of inputs)
    expect(input).toMatchObject({ effect: "ask", message: ASK_MESSAGE });
  await expectNoReviewOutput(harness);
});

test("automation denies stay denied and start no review", async () => {
  const harness = await start({ config: { model: SESSION_MODEL } });
  const inputs = AUTOMATION_RESOURCES.map((resource) => ({
    ...steeringInput(harness, resource, "deny"),
    message: "Host denial",
  }));
  for (const input of inputs) await harness.evaluate(input);
  for (const input of inputs) {
    expect(input.effect).toBe("deny");
    expect(input.message).toBe("Host denial");
  }
  await expectNoReviewOutput(harness);
});

const ALL_STEERING_RESOURCES: readonly string[] = [
  ...STEERING_RESOURCES,
  ...AUTOMATION_RESOURCES,
];

test("escalationMode deny turns steering allows into the deny message and starts no review", async () => {
  const harness = await start({
    config: { model: SESSION_MODEL, escalationMode: "deny" },
  });
  const inputs = ALL_STEERING_RESOURCES.map((resource) =>
    steeringInput(harness, resource, "allow"),
  );
  for (const input of inputs) await harness.evaluate(input);
  for (const input of inputs)
    expect(input).toMatchObject({ effect: "deny", message: DENY_MESSAGE });
  await expectNoReviewOutput(harness);
});

test("escalationMode deny turns steering asks into the deny message and starts no review", async () => {
  const harness = await start({
    config: { model: SESSION_MODEL, escalationMode: "deny" },
  });
  const inputs = ALL_STEERING_RESOURCES.map((resource) =>
    steeringInput(harness, resource, "ask"),
  );
  for (const input of inputs) await harness.evaluate(input);
  for (const input of inputs)
    expect(input).toMatchObject({ effect: "deny", message: DENY_MESSAGE });
  await expectNoReviewOutput(harness);
});

test("a host deny to steer keeps its own message with escalationMode deny", async () => {
  const harness = await start({
    config: { model: SESSION_MODEL, escalationMode: "deny" },
  });
  const inputs = ALL_STEERING_RESOURCES.map((resource) => ({
    ...steeringInput(harness, resource, "deny"),
    message: "Host denial",
  }));
  for (const input of inputs) await harness.evaluate(input);
  for (const input of inputs) {
    expect(input.effect).toBe("deny");
    expect(input.message).toBe("Host denial");
  }
  await expectNoReviewOutput(harness);
});

test("a live escalationMode change from manual to deny and back changes steering answers", async () => {
  const base = liveSettingsOf(
    config({ model: SESSION_MODEL, audit: true, reviewBudgetMs: 5000 }),
  );
  let mode: "manual" | "deny" = "manual";
  const harness = await start({
    config: { model: SESSION_MODEL },
    liveSettings: {
      current: (): LiveSettings => ({ ...base, escalationMode: mode }),
    },
  });
  const allowed = ALL_STEERING_RESOURCES.map((resource) =>
    steeringInput(harness, resource, "allow"),
  );
  for (const input of allowed) await harness.evaluate(input);
  for (const input of allowed)
    expect(input).toMatchObject({ effect: "ask", message: ASK_MESSAGE });
  mode = "deny";
  const denied = ALL_STEERING_RESOURCES.map((resource) =>
    steeringInput(harness, resource, "allow"),
  );
  for (const input of denied) await harness.evaluate(input);
  for (const input of denied)
    expect(input).toMatchObject({ effect: "deny", message: DENY_MESSAGE });
  mode = "manual";
  const asked = ALL_STEERING_RESOURCES.map((resource) =>
    steeringInput(harness, resource, "allow"),
  );
  for (const input of asked) await harness.evaluate(input);
  for (const input of asked)
    expect(input).toMatchObject({ effect: "ask", message: ASK_MESSAGE });
  await expectNoReviewOutput(harness);
});

test("when the live config cannot be read the startup escalationMode decides steering", async () => {
  const unreadableLiveSettings = {
    current: (): LiveSettings => {
      throw new Error("live settings unreadable");
    },
  };
  const harness = await start({
    config: { model: SESSION_MODEL, escalationMode: "deny" },
    liveSettings: unreadableLiveSettings,
  });
  const input = steeringInput(harness, STEERING_RESOURCES[0], "allow");
  await harness.evaluate(input);
  expect(input).toMatchObject({ effect: "deny", message: DENY_MESSAGE });
  expect(harness.reviews()).toBe(0);
  expect((await harness.rpc.snapshot()).reviews).toEqual([]);
  await expect(harness.records()).rejects.toThrow("ENOENT");
});

test("a fixed model with escalationMode deny stays on the normal review path", async () => {
  const harness = await start({
    config: { model: "fixture/reviewer", escalationMode: "deny" },
  });
  const allowed = ALL_STEERING_RESOURCES.map((resource) =>
    steeringInput(harness, resource, "allow"),
  );
  for (const input of allowed) await harness.evaluate(input);
  for (const input of allowed) {
    expect(input.effect).toBe("allow");
    expect(input.message).toBeUndefined();
  }
  const denied = ALL_STEERING_RESOURCES.map((resource) => ({
    ...steeringInput(harness, resource, "deny"),
    message: "Host denial",
  }));
  for (const input of denied) await harness.evaluate(input);
  for (const input of denied) {
    expect(input.effect).toBe("deny");
    expect(input.message).toBe("Host denial");
  }
  expect(harness.reviews()).toBe(0);
  harness.tool("execute.before", {
    sessionID: "ses_main",
    messageID: "msg_tool",
    id: "call_asked",
    input: { code: "return 1" },
  });
  const asked = {
    ...steeringInput(harness, STEERING_RESOURCES[0], "ask"),
    source: { type: "tool" as const, messageID: "msg_tool", id: "call_asked" },
  };
  await harness.evaluate(asked);
  expect(harness.reviews()).toBe(1);
  expect(asked.effect).toBe("allow");
  expect(asked.message).toBeUndefined();
});
