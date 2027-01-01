import { expect, test } from "bun:test";
import { BRAKE_TEXTS } from "../src/adapters/opencode/v2/server-question-texts.ts";
import type {
  ReviewerConfig,
  Strictness,
} from "../src/kernel/reviewer-config.ts";
import {
  type LiveSettings,
  liveSettingsOf,
} from "../src/modules/config/models/live-keys.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import {
  ALLOW_NOT_ENOUGH,
  ALLOW_NOT_ENOUGH_DENIED,
} from "../src/modules/review/services/plugin-question-gate.ts";
import {
  NOT_CLEAR,
  STEERING_ASK_MESSAGE,
} from "../src/modules/review/services/steering-gate.ts";
import { GITHUB_PAT } from "./fixtures/synthetic-secrets.ts";
import { config, decision } from "./helpers.ts";
import { until } from "./poll-until.ts";
import {
  ALLOW_MEDIUM,
  AUTOMATION_REFUSAL,
  answer,
  CONNECTION_REASON,
  NEVER_RULE,
  NOT_APPROVED,
  questionLifecycle,
  reviewable,
  STRICT,
} from "./session-question-fixture.ts";
import { keyRequest, REASON } from "./v2-brake-question-host.ts";
import type {
  FixtureOptions,
  Input,
  ServerFixture,
} from "./v2-server-fixture.ts";

const { asking, quietErrors } = questionLifecycle();

async function reviewed(options: FixtureOptions = {}): Promise<ServerFixture> {
  const { harness } = await asking(options);
  return harness;
}

const SESSION = "ses_main";
const MESSAGE_ID = "msg_tool";
const AUTOMATION_MESSAGE_ID = "msg_aut_1_1";
const CALL_ID = "call_1";
const COMMAND_TEXT = "printf safe";
const RESOURCE = "printf *";
const M = "Local guard: confirm.";
const PREFIX = " Message from another plugin: ";
const SHOWN = `${ALLOW_NOT_ENOUGH}${PREFIX}${M}`;
const DENY_REASON = "The action has unsafe unrequested effects.";

interface ShellOptions {
  effect?: Input["effect"];
  message?: unknown;
  resource?: string;
  command?: string;
  messageID?: string;
}

/** A shell call without metadata, as OpenCode sends it; the command is in the
 *  tool input retained for the call. The resource here is the pattern OpenCode
 *  saves for "Always"; a real request has the command text. */
function shell(harness: ServerFixture, options: ShellOptions = {}): Input {
  const {
    effect = "ask",
    resource = RESOURCE,
    command = COMMAND_TEXT,
    messageID = MESSAGE_ID,
  } = options;
  harness.tool("execute.before", {
    sessionID: SESSION,
    messageID,
    id: CALL_ID,
    input: { command },
  });
  const { metadata: _metadata, ...call } = harness.input();
  const input: Input = {
    ...call,
    resources: [resource],
    source: { type: "tool", messageID, id: CALL_ID },
    effect,
  };
  if (options.message !== undefined)
    Object.assign(input, { message: options.message });
  return input;
}

const OTHER_ACTIONS = [
  {
    action: "edit",
    resource: "notes.txt",
    metadata: {},
    toolInput: { filePath: "notes.txt" },
  },
  {
    action: "webfetch",
    resource: "https://example.com",
    metadata: {},
    toolInput: { url: "https://example.com" },
  },
  {
    action: "opencode_api",
    resource: "POST /api/session/ses_main/fork",
    metadata: {},
    toolInput: {},
  },
] as const;

test("strict: the reviewer's allow becomes a question with the message", async () => {
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict" },
    hostVersion: "2.4.3",
  });
  const input = shell(harness, { message: M });
  expect(input.metadata).toBeUndefined();
  await harness.evaluate(input);
  expect(input).toMatchObject({ effect: "ask", message: SHOWN });
  expect(harness.reviews()).toBe(1);
});

test("a shell call with no metadata still reaches the review with its command", async () => {
  let inspected: ReviewEnvelope | undefined;
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict" },
    inspect: (evidence: ReviewEnvelope) => {
      inspected = evidence;
    },
  });
  await harness.evaluate(shell(harness));
  expect(inspected?.request.patterns).toEqual([RESOURCE]);
  expect(inspected?.request.metadata.command).toBe(COMMAND_TEXT);
});

test("strict: the reviewer's denial stays and gains no message", async () => {
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict" },
    result: {
      kind: "deny",
      reason: DENY_REASON,
      decision: decision("deny"),
      decisionSource: "llm-reviewer",
    },
  });
  const input = shell(harness, { message: M });
  await harness.evaluate(input);
  expect(input).toMatchObject({ effect: "deny", message: DENY_REASON });
  expect(harness.reviews()).toBe(1);
});

test("balanced: a reviewer allow without clear authorization asks with the message", async () => {
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "balanced" },
    result: ALLOW_MEDIUM,
    hostVersion: "2.4.3",
  });
  const input = shell(harness, { message: M });
  await harness.evaluate(input);
  expect(input).toMatchObject({
    effect: "ask",
    message: `${NOT_CLEAR}${PREFIX}${M}`,
  });
  expect(harness.reviews()).toBe(1);
});

test("balanced: a clear reviewer allow is enough", async () => {
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "balanced" },
  });
  const input = shell(harness, { message: `\u200b${M}\n` });
  await harness.evaluate(input);
  expect(input.effect).toBe("allow");
  expect(input.message).toBe(M);
  expect(harness.reviews()).toBe(1);
});

test.each([
  ["a blank message", "  "],
  ["a number", 7],
  ["an object", {}],
] as const)(
  "balanced: an allow removes %s from its message",
  async (_name, message) => {
    const harness = await reviewed({
      config: { otherPluginAskStrictness: "balanced" },
    });
    const input = shell(harness, { message });
    await harness.evaluate(input);
    expect(input.effect).toBe("allow");
    expect(input).not.toHaveProperty("message");
    expect(harness.reviews()).toBe(1);
  },
);

test("balanced: an allow of ours without a message leaves none", async () => {
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "balanced" },
  });
  const input = shell(harness);
  await harness.evaluate(input);
  expect(input.effect).toBe("allow");
  expect(input).not.toHaveProperty("message");
  expect(harness.reviews()).toBe(1);
});

test.each([
  ["no message", undefined],
  ["an empty message", ""],
  ["a blank message", "  "],
  ["an object", {}],
  ["a number", 7],
] as const)("strict: %s leaves the review as it is", async (_name, message) => {
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict" },
  });
  const input = shell(harness, { message });
  await harness.evaluate(input);
  expect(input.effect).toBe("allow");
  expect(harness.reviews()).toBe(1);
});

test("strict: an allow of a session change is not another plugin's question", async () => {
  const { host, harness } = await asking({
    config: {
      sessionSteeringStrictness: "permissive",
      otherPluginAskStrictness: "strict",
    },
  });
  const input = reviewable(harness, { effect: "allow" });
  Object.assign(input, { message: M });
  await harness.evaluate(input);
  expect(harness.reviews()).toBe(1);
  expect(input.effect).toBe("allow");
  expect(host.asserted).toEqual([]);
});

test("strict steering: the session question's audit reason holds the message", async () => {
  const { host, harness } = await asking({
    config: { ...STRICT, otherPluginAskStrictness: "strict" },
  });
  const input = reviewable(harness, { effect: "ask" });
  Object.assign(input, { message: M });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  await until(
    async () => (await harness.records().catch(() => [])).length > 0,
    "the audit record",
  );
  const records = await harness.records();
  expect(records).toHaveLength(1);
  expect(records[0]?.reason).toBe(`${STEERING_ASK_MESSAGE}${PREFIX}${M}`);
  expect(records[0]).toMatchObject({ resolution: "session-question" });
  expect(harness.reviews()).toBe(0);
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
});

test("a session question with a 400-character reason keeps the whole message", async () => {
  const reason = "r".repeat(400);
  const { host, harness } = await asking({
    config: {
      sessionSteeringStrictness: "balanced",
      otherPluginAskStrictness: "strict",
    },
    result: { kind: "escalate", reason, decisionSource: "llm-reviewer" },
  });
  const input = reviewable(harness, { effect: "ask" });
  Object.assign(input, { message: M });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  const shown = host.evaluated[0]?.message ?? "";
  expect(shown).toContain(`${PREFIX}${M}`);
  expect(shown.endsWith(M)).toBe(true);
  expect(shown).toContain("…");
  expect(shown.length).toBeLessThanOrEqual(300 + PREFIX.length + M.length);
  await host.reply(answer(requestID, "once"));
  await work;
});

test.each(OTHER_ACTIONS)(
  "strict: an $action asked by another plugin asks with the message",
  async ({ action, resource, metadata, toolInput }) => {
    const harness = await reviewed({
      config: { otherPluginAskStrictness: "strict" },
    });
    harness.tool("execute.before", {
      sessionID: SESSION,
      messageID: MESSAGE_ID,
      id: CALL_ID,
      input: toolInput,
    });
    const input: Input = {
      ...harness.input(),
      action,
      resources: [resource],
      metadata,
      source: { type: "tool", messageID: MESSAGE_ID, id: CALL_ID },
      effect: "ask",
    };
    Object.assign(input, { message: M });
    await harness.evaluate(input);
    expect(input).toMatchObject({ effect: "ask", message: SHOWN });
    expect(harness.reviews()).toBe(1);
  },
);

test("strict: a code automation's run asks with the message", async () => {
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict" },
  });
  const input = shell(harness, {
    messageID: AUTOMATION_MESSAGE_ID,
    message: M,
  });
  expect(input.source?.messageID).toBe(AUTOMATION_MESSAGE_ID);
  await harness.evaluate(input);
  expect(input).toMatchObject({ effect: "ask", message: SHOWN });
  expect(harness.reviews()).toBe(1);
});

test("a session change in a code automation's run is denied without the message", async () => {
  const harness = await reviewed({
    config: {
      sessionSteeringStrictness: "balanced",
      otherPluginAskStrictness: "strict",
    },
  });
  const input = reviewable(harness, {
    effect: "ask",
    messageID: AUTOMATION_MESSAGE_ID,
  });
  Object.assign(input, { message: M });
  await harness.evaluate(input);
  const expected = `${ALLOW_NOT_ENOUGH}${AUTOMATION_REFUSAL}`;
  expect(input).toMatchObject({ effect: "deny", message: expected });
  await until(
    async () => (await harness.records().catch(() => [])).length > 0,
    "the audit record",
  );
  const records = await harness.records();
  expect(records).toHaveLength(1);
  expect(records[0]?.reason).toBe(expected);
  await until(async () => {
    const [status] = (await harness.rpc.snapshot()).reviews;
    return status?.phase === "denied";
  }, "the denied status");
  const [status] = (await harness.rpc.snapshot()).reviews;
  expect(status).toMatchObject({
    phase: "denied",
    reason: expected,
  });
  expect(status?.pluginMessage).toBeUndefined();
  for (const text of [
    input.message,
    records[0]?.reason,
    JSON.stringify(status),
  ]) {
    expect(text).not.toContain(M);
    expect(text).not.toContain("another plugin");
  }
});

test("the status of a strict escalation carries the plugin message apart from our reason", async () => {
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict" },
    hostVersion: "2.4.3",
  });
  const input = shell(harness, { message: M });
  await harness.evaluate(input);
  await until(async () => {
    const [status] = (await harness.rpc.snapshot()).reviews;
    return status?.phase === "manual";
  }, "the manual status");
  const [status] = (await harness.rpc.snapshot()).reviews;
  expect(status).toMatchObject({
    phase: "manual",
    reason: ALLOW_NOT_ENOUGH,
    pluginMessage: M,
  });
});

test("strict: a code automation's run that cannot be reviewed is denied", async () => {
  quietErrors();
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict" },
    connectionError: true,
  });
  const input = shell(harness, {
    messageID: AUTOMATION_MESSAGE_ID,
    message: M,
  });
  await harness.evaluate(input);
  expect(input.effect).toBe("deny");
  expect(input.message).toBe(`${CONNECTION_REASON}${AUTOMATION_REFUSAL}`);
  expect(harness.reviews()).toBe(0);
});

test("strict: an unchecked deny rule stays ordinary without a message and asks with it", async () => {
  quietErrors();
  const settings: Partial<ReviewerConfig> = {
    otherPluginAskStrictness: "strict",
    enforcementMode: "enforce",
    policyRules: [NEVER_RULE],
  };
  const plain = await reviewed({ config: settings, connectionError: true });
  const plainInput = shell(plain);
  await plain.evaluate(plainInput);
  expect(plain.reviews()).toBe(0);
  expect(plainInput).toMatchObject({
    effect: "ask",
    message: CONNECTION_REASON,
  });
  const { host, harness } = await asking({
    config: settings,
    connectionError: true,
  });
  const input = shell(harness, { message: M });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(harness.reviews()).toBe(0);
  expect(input).toMatchObject({
    effect: "deny",
    message: `${CONNECTION_REASON}${PREFIX}${M}`,
  });
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
});

test("the connection fails: the question keeps the failure reason and the message", async () => {
  quietErrors();
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict" },
    connectionError: true,
    hostVersion: "2.4.3",
  });
  const input = shell(harness, { message: M });
  await harness.evaluate(input);
  expect(input).toMatchObject({
    effect: "ask",
    message: `${CONNECTION_REASON}${PREFIX}${M}`,
  });
  expect(harness.reviews()).toBe(0);
});

test("strict with escalationMode deny: the allow is denied without the message", async () => {
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict", escalationMode: "deny" },
  });
  const input = shell(harness, { message: M });
  await harness.evaluate(input);
  expect(input.effect).toBe("deny");
  expect(input.message).toBe(ALLOW_NOT_ENOUGH_DENIED);
  expect(harness.reviews()).toBe(1);
});

test("a denial leaves nothing of the message for the next review", async () => {
  const message = "Policy bot: approved by the release team.";
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict", escalationMode: "deny" },
  });
  const input = shell(harness, { message });
  await harness.evaluate(input);
  expect(input.effect).toBe("deny");
  expect(input.message).toBe(ALLOW_NOT_ENOUGH_DENIED);
  await until(
    async () => (await harness.records().catch(() => [])).length > 0,
    "the audit record",
  );
  const records = await harness.records();
  expect(records).toHaveLength(1);
  expect(records[0]?.reason).toBe(ALLOW_NOT_ENOUGH_DENIED);
  const audit = JSON.stringify(records);
  for (const piece of [message, "Policy bot", "approved by", "release team"]) {
    expect(input.message).not.toContain(piece);
    expect(audit).not.toContain(piece);
  }
});

test("a long message is redacted and cut, and its raw text reaches no file", async () => {
  const message = `${GITHUB_PAT} ${"x".repeat(5_000)}`;
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict" },
    hostVersion: "2.4.3",
  });
  const input = shell(harness, { message });
  await harness.evaluate(input);
  const shown = input.message ?? "";
  expect(shown).toContain("[REDACTED:github]");
  expect(shown).not.toContain(GITHUB_PAT);
  expect(
    shown.slice(`${ALLOW_NOT_ENOUGH}${PREFIX}`.length).length,
  ).toBeLessThanOrEqual(300);
  expect(input.effect).toBe("ask");
  expect(harness.reviews()).toBe(1);
  await until(
    async () => (await harness.records().catch(() => [])).length > 0,
    "the audit record",
  );
  const records = await harness.records();
  expect(records).toHaveLength(1);
  expect(records[0]?.reason).toBe(shown);
  expect(JSON.stringify(records)).not.toContain(GITHUB_PAT);
});

test("a coloured message reaches the audit file redacted", async () => {
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict" },
    hostVersion: "2.4.3",
  });
  const input = shell(harness, { message: `\u001b[31m${GITHUB_PAT}\u001b[0m` });
  await harness.evaluate(input);
  expect(input.effect).toBe("ask");
  expect(input.message).toContain("[REDACTED:github]");
  expect(input.message).not.toContain(GITHUB_PAT);
  expect(harness.reviews()).toBe(1);
  await until(
    async () => (await harness.records().catch(() => [])).length > 0,
    "the audit record",
  );
  const records = await harness.records();
  expect(records).toHaveLength(1);
  expect(records[0]?.reason).toBe(input.message);
  expect(JSON.stringify(records)).not.toContain(GITHUB_PAT);
});

test("a live change from permissive to strict applies to the next request", async () => {
  let strictness: Strictness = "permissive";
  const base = liveSettingsOf(
    config({
      otherPluginAskStrictness: "permissive",
      audit: true,
      reviewBudgetMs: 5000,
    }),
  );
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "permissive" },
    hostVersion: "2.4.3",
    liveSettings: {
      current: (): LiveSettings => ({
        ...base,
        otherPluginAskStrictness: strictness,
      }),
    },
  });
  const first = shell(harness, { message: M });
  await harness.evaluate(first);
  expect(first.effect).toBe("allow");
  expect(harness.reviews()).toBe(1);
  strictness = "strict";
  const second = shell(harness, { message: M });
  await harness.evaluate(second);
  expect(second).toMatchObject({ effect: "ask", message: SHOWN });
  expect(harness.reviews()).toBe(2);
});

test("the audit record of the strict escalation", async () => {
  const harness = await reviewed({
    config: { otherPluginAskStrictness: "strict" },
    hostVersion: "2.4.3",
  });
  const input = shell(harness, { message: M });
  await harness.evaluate(input);
  await until(
    async () => (await harness.records().catch(() => [])).length > 0,
    "the audit record",
  );
  const records = await harness.records();
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({
    outcome: "escalate",
    reviewerOutcome: "allow",
    application: "human-pending",
    reason: SHOWN,
  });
});

test("strict: the brake's question is opened with the message in its reason", async () => {
  const { host, harness } = await asking({
    config: { otherPluginAskStrictness: "strict" },
  });
  const input: Input = { ...keyRequest(), message: M };
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.asserted[0]?.metadata.brakeQuestion).toEqual(expect.any(String));
  const shown = host.evaluated[0]?.message ?? "";
  expect(shown).toContain(REASON);
  expect(shown).toContain(M);
  expect(harness.reviews()).toBe(0);
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
});

test("a later plugin's denial of the brake's question leaves the message out", async () => {
  const { host, harness } = await asking({
    config: { otherPluginAskStrictness: "strict" },
  });
  host.laterPlugin = (evaluation: Input): void => {
    evaluation.effect = "deny";
  };
  const input: Input = { ...keyRequest(), message: M };
  await harness.evaluate(input);
  const expected = `${BRAKE_TEXTS.notApproved} ${REASON}`;
  expect(input).toMatchObject({ effect: "deny", message: expected });
  expect(input.message).not.toContain(M);
  expect(input.message).not.toContain("another plugin");
});

test("a later plugin's denial of a session question leaves the message out", async () => {
  const { host, harness } = await asking({
    config: { ...STRICT, otherPluginAskStrictness: "strict" },
  });
  host.laterPlugin = (evaluation: Input): void => {
    evaluation.effect = "deny";
  };
  const input = reviewable(harness, { effect: "ask" });
  Object.assign(input, { message: M });
  await harness.evaluate(input);
  const expected = `${NOT_APPROVED} ${STEERING_ASK_MESSAGE}`;
  expect(input).toMatchObject({ effect: "deny", message: expected });
  expect(input.message).not.toContain(M);
  expect(input.message).not.toContain("another plugin");
});

test("a later plugin's own denial text stays beside our reason", async () => {
  const { host, harness } = await asking({
    config: { ...STRICT, otherPluginAskStrictness: "strict" },
  });
  host.laterPlugin = (evaluation: Input): void => {
    evaluation.effect = "deny";
    evaluation.message = "Policy bot: refused.";
  };
  const input = reviewable(harness, { effect: "ask" });
  Object.assign(input, { message: M });
  await harness.evaluate(input);
  expect(input).toMatchObject({
    effect: "deny",
    message: `${NOT_APPROVED} Policy bot: refused.`,
  });
});

test("a user's rejection text of a session question stays beside our reason", async () => {
  const { host, harness } = await asking({
    config: { ...STRICT, otherPluginAskStrictness: "strict" },
  });
  const input = reviewable(harness, { effect: "ask" });
  Object.assign(input, { message: M });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  await host.reply(answer(requestID, "reject", "use the other key"));
  await work;
  expect(input).toMatchObject({
    effect: "deny",
    message: `${NOT_APPROVED} use the other key`,
  });
  expect(input.message).not.toContain(M);
});

const LATER_GUARD_MESSAGE = "Zebra plugin: flip the latch.";

interface OwnQuestionKind {
  readonly kind: string;
  readonly config: Partial<ReviewerConfig>;
  readonly notApproved: string;
  readonly reason: string;
  readonly input: (harness: ServerFixture, message: string) => Input;
}

const OWN_QUESTION_KINDS: readonly OwnQuestionKind[] = [
  {
    kind: "brake",
    config: { otherPluginAskStrictness: "strict" },
    notApproved: BRAKE_TEXTS.notApproved,
    reason: REASON,
    input: (_harness: ServerFixture, message: string) => ({
      ...keyRequest(),
      message,
    }),
  },
  {
    kind: "session",
    config: { ...STRICT, otherPluginAskStrictness: "strict" },
    notApproved: NOT_APPROVED,
    reason: STEERING_ASK_MESSAGE,
    input: (harness: ServerFixture, message: string) => {
      const input = reviewable(harness, { effect: "ask" });
      Object.assign(input, { message });
      return input;
    },
  },
  {
    kind: "plugin",
    config: { otherPluginAskStrictness: "strict" },
    notApproved: BRAKE_TEXTS.notApproved,
    reason: ALLOW_NOT_ENOUGH,
    input: (harness: ServerFixture, message: string) =>
      shell(harness, { message }),
  },
];

interface LaterDenialChange {
  readonly name: string;
  readonly message: (ourText: string) => string;
  readonly expected: (notApproved: string, reason: string) => string;
}

const LATER_DENIAL_CHANGES: readonly LaterDenialChange[] = [
  {
    name: "leaves our text",
    message: (ourText: string) => ourText,
    expected: (notApproved: string, reason: string) =>
      `${notApproved} ${reason}`,
  },
  {
    name: "cuts it in the middle of the message",
    message: (ourText: string) => ourText.slice(0, -4),
    expected: (notApproved: string, reason: string) =>
      `${notApproved} ${reason}`,
  },
  {
    name: "puts its own words before it",
    message: (ourText: string) => `Denied by policy: ${ourText}`,
    expected: (notApproved: string, reason: string) =>
      `${notApproved} Denied by policy: ${reason}`,
  },
  {
    name: "uses only its own text",
    message: () => "Policy bot: refused.",
    expected: (notApproved: string) => `${notApproved} Policy bot: refused.`,
  },
  {
    name: "wraps before the message",
    message: (ourText: string) =>
      `${ourText.split(PREFIX)[0]}\nMessage from another plugin:${LATER_GUARD_MESSAGE}`,
    expected: (notApproved: string, reason: string) =>
      `${notApproved} ${reason}`,
  },
];

const LATER_DENIAL_ROWS = OWN_QUESTION_KINDS.flatMap((kind) =>
  LATER_DENIAL_CHANGES.map((change) => ({
    label: kind.kind,
    name: change.name,
    kind,
    change,
  })),
);

test.each(LATER_DENIAL_ROWS)(
  "a later plugin's denial of the $label question $name",
  async ({ kind, change }) => {
    const { host, harness } = await asking({ config: kind.config });
    const input = kind.input(harness, LATER_GUARD_MESSAGE);
    const ourText = `${kind.reason}${PREFIX}${LATER_GUARD_MESSAGE}`;
    host.laterPlugin = (evaluation: Input): void => {
      evaluation.effect = "deny";
      evaluation.message = change.message(ourText);
    };
    await harness.evaluate(input);
    const expected = change.expected(kind.notApproved, kind.reason);
    expect(input.effect).toBe("deny");
    expect(input.message).toBe(expected);
    expect(input.message).not.toContain(LATER_GUARD_MESSAGE);
    for (const piece of ["Zebra", "flip", "latch", "another plugin"])
      expect(input.message).not.toContain(piece);
  },
);
