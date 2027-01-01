import { expect, test } from "bun:test";
import { BRAKE_QUESTION_MS } from "../src/adapters/opencode/v2/server-brake-question.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import {
  ALLOW_NOT_ENOUGH,
  ALLOW_NOT_ENOUGH_DENIED,
} from "../src/modules/review/services/plugin-question-gate.ts";
import {
  NOT_CLEAR,
  STEERING_ASK_MESSAGE,
} from "../src/modules/review/services/steering-gate.ts";
import type { ReviewUiStatus } from "../src/modules/status/models/ui-protocol.ts";
import { until } from "./poll-until.ts";
import {
  ALLOW_MEDIUM,
  answer,
  COMMAND_NOT_APPROVED,
  CONNECTION_REASON,
  metadata,
  NEVER_RULE,
  questionLifecycle,
  reviewable,
  UUID,
} from "./session-question-fixture.ts";
import { keyRequest, REASON } from "./v2-brake-question-host.ts";
import type {
  FixtureOptions,
  Input,
  ServerFixture,
} from "./v2-server-fixture.ts";

const { asking, held, quietErrors } = questionLifecycle();

const SESSION = "ses_main";
const MESSAGE_ID = "msg_tool";
const CALL_ID = "call_1";
const COMMAND_TEXT = "printf safe";
const RESOURCE = "printf *";
const CODE = 'const marker = "x";';
const CODE_AUTOMATION_CALL: Record<string, unknown> = {
  name: "fixture-code",
  trigger: { type: "at", at: "in 10 minutes" },
  action: { type: "code", code: CODE },
};
const CODE_AUTOMATION_METADATA: Record<string, unknown> = {
  automation: "fixture-code",
  trigger: CODE_AUTOMATION_CALL.trigger,
  unattended: true,
  code: CODE,
  tools: [],
};
const M = "Local guard: confirm.";
const PREFIX = " Message from another plugin: ";
const SHOWN = `${ALLOW_NOT_ENOUGH}${PREFIX}${M}`;
const REVIEWER_ESCALATE = "The reviewer wants a person to decide.";
const REVIEWER_ESCALATE_RESULT = {
  kind: "escalate",
  reason: REVIEWER_ESCALATE,
  decisionSource: "llm-reviewer",
} as const;
const STRICT_OTHER = { otherPluginAskStrictness: "strict" } as const;
const BALANCED_OTHER = { otherPluginAskStrictness: "balanced" } as const;
const PERMISSIVE_OTHER = { otherPluginAskStrictness: "permissive" } as const;
const ENFORCE_NEVER: Partial<ReviewerConfig> = {
  ...STRICT_OTHER,
  enforcementMode: "enforce",
  policyRules: [NEVER_RULE],
};
const PLUGIN_NOT_APPROVED: string = COMMAND_NOT_APPROVED;
const PLUGIN_REFUSED_BY_RULES =
  "OpenCode's own permission rules refused the question about this command, so nobody was asked. Do not try it in another form.";
const PLUGIN_UNANSWERED =
  "Nobody answered the question about this command within 30 minutes.";
const PLUGIN_CLOSED =
  "The question about this command was closed before anyone answered it.";
const OTHER_QUESTION =
  "This request carries the ID of another question of the permission reviewer, so it was refused.";
const INCOMPLETE =
  "Automatic approval is blocked: a material part of the pending action was elided, truncated or hidden by secret redaction in the reviewer evidence, so the model judged an incomplete view of the action.";

interface ShellOptions {
  effect?: Input["effect"];
  message?: unknown;
  resource?: string;
  resources?: readonly string[];
  command?: string;
  messageID?: string;
  metadata?: Record<string, unknown>;
  toolInput?: unknown;
  tool?: string;
  source?: boolean;
}

/** A shell call without metadata, as OpenCode sends it; the command is in
 *  the tool input retained for the call. The default resource is the pattern
 *  OpenCode saves for "Always"; a real request has the command text. */
function shell(harness: ServerFixture, options: ShellOptions = {}): Input {
  const {
    effect = "ask",
    resource = RESOURCE,
    resources,
    command = COMMAND_TEXT,
    messageID = MESSAGE_ID,
    metadata,
    toolInput = { command },
    tool = "shell",
    source = true,
  } = options;
  if (source)
    harness.tool("execute.before", {
      sessionID: SESSION,
      messageID,
      id: CALL_ID,
      tool,
      input: toolInput,
    });
  const input: Input = {
    sessionID: SESSION,
    agent: "build",
    action: "shell",
    resources: resources === undefined ? [resource] : [...resources],
    ...(source ? { source: { type: "tool", messageID, id: CALL_ID } } : {}),
    effect,
    ...(metadata === undefined ? {} : { metadata }),
  };
  if (options.message !== undefined)
    Object.assign(input, { message: options.message });
  return input;
}

function otherAction(
  harness: ServerFixture,
  action: string,
  resource: string,
  toolInput: Record<string, unknown>,
  message: string,
): Input {
  harness.tool("execute.before", {
    sessionID: SESSION,
    messageID: MESSAGE_ID,
    id: CALL_ID,
    input: toolInput,
  });
  return {
    sessionID: SESSION,
    agent: "build",
    action,
    resources: [resource],
    metadata: {},
    source: { type: "tool", messageID: MESSAGE_ID, id: CALL_ID },
    effect: "ask",
    message,
  };
}

/** What the agent reads on a refusal holds no part of the other plugin's message. */
function expectNoMessage(text: string | undefined): void {
  expect(text).toBeDefined();
  expect(text).not.toContain(M);
  for (const piece of ["Local guard", "confirm"])
    expect(text).not.toContain(piece);
}

test("strict: the reviewer's allow opens our own question with the message", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  const input = shell(harness, { message: M });
  expect(input.metadata).toBeUndefined();
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.asserted).toHaveLength(1);
  expect(host.asserted[0] as unknown).toEqual({
    sessionID: SESSION,
    agent: "build",
    action: "shell",
    resources: [RESOURCE],
    metadata: {
      required: true,
      pluginQuestion: expect.stringMatching(UUID),
    },
    source: input.source,
  });
  expect(host.asserted[0]).not.toHaveProperty("save");
  expect(host.evaluated).toMatchObject([{ effect: "ask", message: SHOWN }]);
  expect(input).toMatchObject({ effect: "deny", message: SHOWN });
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
  expect(input.message).toBeUndefined();
});

const OWN_QUESTION_CASES: readonly {
  readonly name: string;
  readonly config: Partial<ReviewerConfig>;
  readonly more: FixtureOptions;
  readonly shown: string;
}[] = [
  {
    name: "balanced, allow with medium",
    config: BALANCED_OTHER,
    more: { result: ALLOW_MEDIUM },
    shown: `${NOT_CLEAR}${PREFIX}${M}`,
  },
  {
    name: "the reviewer's escalate",
    config: STRICT_OTHER,
    more: { result: REVIEWER_ESCALATE_RESULT },
    shown: `${REVIEWER_ESCALATE}${PREFIX}${M}`,
  },
  {
    name: "connectionError",
    config: BALANCED_OTHER,
    more: { connectionError: true },
    shown: `${CONNECTION_REASON}${PREFIX}${M}`,
  },
];

test.each(OWN_QUESTION_CASES)(
  "$name opens our own question with the message",
  async ({ config, more, shown }) => {
    if (more.connectionError) quietErrors();
    const { host, harness } = await asking({ ...more, config });
    const input = shell(harness, { message: M });
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    expect(host.asserted).toHaveLength(1);
    expect(metadata(host.asserted[0])).toMatchObject({
      required: true,
      pluginQuestion: expect.stringMatching(UUID),
    });
    expect(host.evaluated[0]).toMatchObject({ effect: "ask", message: shown });
    expect(input).toMatchObject({ effect: "deny", message: shown });
    await host.reply(answer(requestID, "once"));
    await work;
    expect(input.effect).toBe("allow");
  },
);

test.each([
  [undefined, PLUGIN_NOT_APPROVED],
  ["use b", `${PLUGIN_NOT_APPROVED} use b`],
])(
  "a rejection with the text %p refuses with the command text",
  async (text, message) => {
    const { host, harness } = await asking({ config: STRICT_OTHER });
    const input = shell(harness, { message: M });
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    await host.reply(answer(requestID, "reject", text));
    await work;
    expect(input).toMatchObject({ effect: "deny", message });
    expect(input.message).toBe(message);
    expectNoMessage(input.message);
  },
);

test("30 minutes without an answer close our own question", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  const input = shell(harness, { message: M });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.clock.held()).toEqual([BRAKE_QUESTION_MS]);
  host.clock.fire(BRAKE_QUESTION_MS);
  await work;
  expect(input).toMatchObject({ effect: "deny", message: PLUGIN_UNANSWERED });
  expect(input.message).toBe(PLUGIN_UNANSWERED);
  expectNoMessage(input.message);
  expect(host.replies).toEqual([
    answer(requestID, "reject", PLUGIN_UNANSWERED),
  ]);
  expect(host.clock.held()).toEqual([]);
});

test("an interrupt closes our own question and a late once changes nothing", async () => {
  const never = held();
  const { host, harness } = await asking({
    config: STRICT_OTHER,
    reply: () => never,
  });
  const input = shell(harness, { message: M });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  harness.event(SESSION);
  await work;
  expect(input).toMatchObject({ effect: "deny", message: PLUGIN_CLOSED });
  expect(input.message).toBe(PLUGIN_CLOSED);
  expectNoMessage(input.message);
  await host.reply(answer(requestID, "once"));
  await host.delivered();
  expect(input.effect).toBe("deny");
  expect(input.message).toBe(PLUGIN_CLOSED);
  expect(host.clock.held()).toEqual([]);
});

test("shutdown closes our own question", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  const input = shell(harness, { message: M });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  await harness.dispose();
  await work;
  expect(input).toMatchObject({ effect: "deny", message: PLUGIN_CLOSED });
  expect(input.message).toBe(PLUGIN_CLOSED);
  expectNoMessage(input.message);
  expect(host.replies).toEqual([answer(requestID, "reject", PLUGIN_CLOSED)]);
  expect(host.pending.size).toBe(0);
  expect(host.clock.held()).toEqual([]);
});

test("OpenCode's own rules refuse our own question", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  host.rules = [{ resource: RESOURCE, effect: "deny" }];
  const input = shell(harness, { message: M });
  await harness.evaluate(input);
  expect(input).toMatchObject({
    effect: "deny",
    message: PLUGIN_REFUSED_BY_RULES,
  });
  expect(input.message).toBe(PLUGIN_REFUSED_BY_RULES);
  expectNoMessage(input.message);
  expect(host.asserted).toHaveLength(1);
  expect(host.clock.held()).toEqual([]);
});

test("another plugin's hook on our own question keeps our question and its text", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  host.earlierPlugin = (evaluation: Input): void => {
    evaluation.effect = "ask";
    evaluation.message = "The guard asks again.";
  };
  const input = shell(harness, { message: M });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.asserted).toHaveLength(1);
  expect(harness.reviews()).toBe(1);
  expect(host.evaluated).toMatchObject([{ effect: "ask", message: SHOWN }]);
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
});

test("a long reason and a long message are cut in our own question", async () => {
  const reason = "r".repeat(2_000);
  const message = "word ".repeat(1_000);
  const cut = `${message.slice(0, 299)}…`;
  const { host, harness } = await asking({
    config: STRICT_OTHER,
    result: { kind: "escalate", reason, decisionSource: "llm-reviewer" },
  });
  const input = shell(harness, { message });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  const shown = host.evaluated[0]?.message ?? "";
  expect(shown.length).toBeLessThanOrEqual(300 + 30 + 300);
  expect(shown).toContain(PREFIX);
  expect(shown).toBe(`${"r".repeat(299)}…${PREFIX}${cut}`);
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
  await until(
    async () => (await harness.records().catch(() => [])).length > 0,
    "the audit record",
  );
  const [record] = await harness.records();
  // The question cuts our reason at 300; the record keeps it up to 1,600.
  expect(record?.reason).toBe(`${"r".repeat(1_599)}…${PREFIX}${cut}`);
});

interface OrdinaryCase {
  readonly name: string;
  readonly more: FixtureOptions;
  readonly input: (harness: ServerFixture) => Input;
  readonly effect: Input["effect"];
  readonly message: string | undefined;
}

const ORDINARY_CASES: readonly OrdinaryCase[] = [
  {
    name: "permissive with the message",
    more: { config: PERMISSIVE_OTHER, result: REVIEWER_ESCALATE_RESULT },
    input: (harness: ServerFixture): Input => shell(harness, { message: M }),
    effect: "ask",
    message: `${REVIEWER_ESCALATE}${PREFIX}${M}`,
  },
  {
    name: "balanced with high authorization",
    more: { config: BALANCED_OTHER },
    input: (harness: ServerFixture): Input => shell(harness, { message: M }),
    effect: "allow",
    message: M,
  },
  {
    name: "an escalation with no message",
    more: { config: BALANCED_OTHER, result: REVIEWER_ESCALATE_RESULT },
    input: (harness: ServerFixture): Input => shell(harness),
    effect: "ask",
    message: REVIEWER_ESCALATE,
  },
  {
    name: "edit asked by another plugin",
    more: { config: STRICT_OTHER },
    input: (harness: ServerFixture): Input =>
      otherAction(harness, "edit", "notes.txt", { filePath: "notes.txt" }, M),
    effect: "ask",
    message: SHOWN,
  },
  {
    name: "webfetch asked by another plugin",
    more: { config: STRICT_OTHER },
    input: (harness: ServerFixture): Input =>
      otherAction(
        harness,
        "webfetch",
        "https://example.com",
        { url: "https://example.com" },
        M,
      ),
    effect: "ask",
    message: SHOWN,
  },
  {
    name: "a host that cannot ask",
    more: { config: STRICT_OTHER, hostVersion: "2.4.3" },
    input: (harness: ServerFixture): Input => shell(harness, { message: M }),
    effect: "ask",
    message: SHOWN,
  },
  {
    name: "a code automation's run",
    more: { config: STRICT_OTHER },
    input: (harness: ServerFixture): Input =>
      shell(harness, { messageID: "msg_aut_1_1", message: M }),
    effect: "ask",
    message: SHOWN,
  },
  {
    name: "the resource * of a code automation's silent check",
    more: { config: STRICT_OTHER },
    input: (harness: ServerFixture): Input =>
      shell(harness, {
        resources: ["*"],
        toolInput: CODE_AUTOMATION_CALL,
        metadata: CODE_AUTOMATION_METADATA,
        message: M,
      }),
    effect: "ask",
    message: `${INCOMPLETE}${PREFIX}${M}`,
  },
  {
    name: "the resource * of a silent check without a source",
    more: { config: STRICT_OTHER },
    input: (harness: ServerFixture): Input =>
      shell(harness, { resources: ["*"], source: false, message: M }),
    effect: "ask",
    message: `${INCOMPLETE}${PREFIX}${M}`,
  },
  {
    name: "the resource * with another from Code Mode's execute",
    more: { config: STRICT_OTHER },
    input: (harness: ServerFixture): Input =>
      shell(harness, {
        resources: ["*", RESOURCE],
        toolInput: { code: CODE },
        message: M,
      }),
    effect: "ask",
    message: `${INCOMPLETE}${PREFIX}${M}`,
  },
  {
    name: "an automation created without a source",
    more: { config: STRICT_OTHER },
    input: (harness: ServerFixture): Input =>
      shell(harness, {
        resources: [COMMAND_TEXT],
        source: false,
        metadata: {
          automation: "aut_1",
          trigger: "manual",
          unattended: true,
          command: COMMAND_TEXT,
        },
        message: M,
      }),
    effect: "ask",
    message: SHOWN,
  },
  {
    name: "a result already answered manually",
    more: {
      config: STRICT_OTHER,
      result: {
        kind: "escalate",
        reason:
          "Request already answered manually; automatic review superseded.",
        decisionSource: "manual-superseded",
      },
    },
    input: (harness: ServerFixture): Input => shell(harness, { message: M }),
    effect: "ask",
    message: "Request already answered manually; automatic review superseded.",
  },
  {
    name: "a reviewer session's failed request",
    more: {
      config: STRICT_OTHER,
      connectionError: true,
      owns: (id: string): boolean => id === SESSION,
    },
    input: (harness: ServerFixture): Input => shell(harness, { message: M }),
    effect: "ask",
    message: `${CONNECTION_REASON}${PREFIX}${M}`,
  },
];

test.each(ORDINARY_CASES)(
  "stays an ordinary question: $name",
  async ({ more, input: makeInput, effect, message }) => {
    if (more.connectionError) quietErrors();
    const { host, harness } = await asking(more);
    const input = makeInput(harness);
    await harness.evaluate(input);
    expect(host.asserted).toEqual([]);
    expect(input).toMatchObject({ effect });
    expect(input.message).toBe(message);
    await until(
      async () => (await harness.records().catch(() => [])).length > 0,
      "the audit record",
    );
    const records = await harness.records();
    expect(records[0]?.resolution).not.toBe("plugin-question");
  },
);

const OPEN_QUESTION_CASES: readonly {
  readonly name: string;
  readonly more?: FixtureOptions;
  readonly input: (harness: ServerFixture) => Input;
  readonly shown?: string;
  readonly reviews?: number;
}[] = [
  {
    name: "a shell command with a * resource beside its command",
    input: (harness: ServerFixture): Input =>
      shell(harness, {
        resources: ["make release", "*"],
        command: "make release",
        message: M,
      }),
  },
  {
    name: "a shell command that is just *",
    input: (harness: ServerFixture): Input =>
      shell(harness, { resources: ["*"], command: "*", message: M }),
  },
  {
    name: "the shell payload with a * resource",
    input: (harness: ServerFixture): Input =>
      shell(harness, {
        resources: ["*"],
        toolInput: { code: COMMAND_TEXT, language: "shell" },
        message: M,
      }),
  },
  {
    name: "a shell automation whose command gives a * resource",
    input: (harness: ServerFixture): Input =>
      shell(harness, {
        resources: ["*"],
        metadata: {
          automation: "fixture-shell",
          trigger: "manual",
          unattended: true,
          command: "*",
        },
        toolInput: {
          name: "fixture-shell",
          trigger: { type: "at", at: "in 10 minutes" },
          action: { type: "shell", command: "*" },
        },
        message: M,
      }),
  },
  {
    name: "unchecked policy rules",
    more: { config: ENFORCE_NEVER, connectionError: true },
    input: (harness: ServerFixture): Input => shell(harness, { message: M }),
    shown: `${CONNECTION_REASON}${PREFIX}${M}`,
  },
  {
    name: "an enforced deny rule that does not match, with a working review",
    more: { config: ENFORCE_NEVER },
    input: (harness: ServerFixture): Input => shell(harness, { message: M }),
    reviews: 1,
  },
];

test.each(OPEN_QUESTION_CASES)(
  "$name opens our own question",
  async ({ more, input: makeInput, shown = SHOWN, reviews }) => {
    if (more?.connectionError) quietErrors();
    const { host, harness } = await asking(more ?? { config: STRICT_OTHER });
    const input = makeInput(harness);
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    expect(host.asserted).toHaveLength(1);
    expect(metadata(host.asserted[0])).toMatchObject({
      required: true,
      pluginQuestion: expect.stringMatching(UUID),
    });
    expect(host.evaluated[0]).toMatchObject({ effect: "ask", message: shown });
    if (reviews !== undefined) expect(harness.reviews()).toBe(reviews);
    await host.reply(answer(requestID, "once"));
    await work;
    expect(input.effect).toBe("allow");
  },
);

test("creating an automation that runs a shell command opens our own question with its metadata", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  const metadataValue = {
    automation: "aut_1",
    trigger: "manual",
    unattended: true,
    command: COMMAND_TEXT,
  };
  const input = shell(harness, {
    resources: [COMMAND_TEXT],
    metadata: metadataValue,
    message: M,
  });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(metadata(host.asserted[0])).toMatchObject({
    ...metadataValue,
    required: true,
    pluginQuestion: expect.stringMatching(UUID),
  });
  expect(host.evaluated[0]).toMatchObject({ effect: "ask", message: SHOWN });
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
});

test("a brake rule on ask opens the brake's question only", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  const input: Input = { ...keyRequest(), message: M };
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.asserted).toHaveLength(1);
  expect(metadata(host.asserted[0])).toMatchObject({
    required: true,
    brakeQuestion: expect.stringMatching(UUID),
  });
  expect(metadata(host.asserted[0])).not.toHaveProperty("pluginQuestion");
  const shown = host.evaluated[0]?.message ?? "";
  expect(shown).toContain(REASON);
  expect(shown).toContain(M);
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
});

test("a session change opens the session's question only", async () => {
  const { host, harness } = await asking({
    config: {
      sessionSteeringStrictness: "strict",
      otherPluginAskStrictness: "strict",
    },
  });
  const input = reviewable(harness, { effect: "ask" });
  Object.assign(input, { message: M });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.asserted).toHaveLength(1);
  expect(metadata(host.asserted[0])).toMatchObject({
    required: true,
    sessionQuestion: expect.stringMatching(UUID),
  });
  expect(metadata(host.asserted[0])).not.toHaveProperty("pluginQuestion");
  expect(host.evaluated[0]).toMatchObject({
    effect: "ask",
    message: `${STEERING_ASK_MESSAGE}${PREFIX}${M}`,
  });
  await host.reply(answer(requestID, "once"));
  await work;
  expect(input.effect).toBe("allow");
});

test("escalationMode deny refuses without a question", async () => {
  const { host, harness } = await asking({
    config: { ...STRICT_OTHER, escalationMode: "deny" },
  });
  const input = shell(harness, { message: M });
  await harness.evaluate(input);
  expect(input).toMatchObject({
    effect: "deny",
    message: ALLOW_NOT_ENOUGH_DENIED,
  });
  expect(host.asserted).toEqual([]);
  await until(
    async () => (await harness.records().catch(() => [])).length > 0,
    "the audit record",
  );
  const records = await harness.records();
  expect(records[0]?.resolution).not.toBe("plugin-question");
});

test("a request that carries the ID of our open question is refused", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  const first = shell(harness, { message: M });
  const firstWork = harness.evaluate(first);
  const requestID = await host.opened();
  const id = String(metadata(host.asserted[0]).pluginQuestion);
  const other = shell(harness, { resource: "printf other" });
  Reflect.set(other, "metadata", { required: true, pluginQuestion: id });
  await harness.evaluate(other);
  expect(other).toMatchObject({ effect: "deny", message: OTHER_QUESTION });
  expect(host.asserted).toHaveLength(1);
  await host.reply(answer(requestID, "once"));
  await firstWork;
});

test.each(["yes", "no", "timeout"] as const)(
  "the audit record after %s has the plugin-question resolution",
  async (ending) => {
    const statuses: ReviewUiStatus[] = [];
    const { host, harness } = await asking({
      config: STRICT_OTHER,
      emit: async (_name: string, payload: unknown): Promise<void> => {
        statuses.push((payload as { status: ReviewUiStatus }).status);
      },
    });
    const input = shell(harness, { message: M });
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
      resolution: "plugin-question",
      decisionSource: "deterministic-policy",
      application: "human-pending",
      reason: SHOWN,
    });
    await until(
      () => statuses.some(({ phase }) => phase === "manual"),
      "the manual status",
    );
    expect(statuses.find(({ phase }) => phase === "manual")).toMatchObject({
      phase: "manual",
      resolution: "plugin-question",
    });
    if (ending === "timeout") host.clock.fire(BRAKE_QUESTION_MS);
    else
      await host.reply(answer(requestID, ending === "yes" ? "once" : "reject"));
    await work;
    expect(input.effect).toBe(ending === "yes" ? "allow" : "deny");
    if (ending === "no") {
      expect(input.message).toBe(PLUGIN_NOT_APPROVED);
      expectNoMessage(input.message);
    }
    if (ending === "timeout") {
      expect(input.message).toBe(PLUGIN_UNANSWERED);
      expectNoMessage(input.message);
    }
    await harness.dispose();
    expect(await harness.records()).toHaveLength(1);
  },
);

test("a later plugin's denial of our question leaves the message out", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  host.laterPlugin = (evaluation: Input): void => {
    evaluation.effect = "deny";
  };
  const input = shell(harness, { message: M });
  await harness.evaluate(input);
  const expected = `${PLUGIN_NOT_APPROVED} ${ALLOW_NOT_ENOUGH}`;
  expect(input).toMatchObject({ effect: "deny", message: expected });
  expect(input.message).toBe(expected);
  expectNoMessage(input.message);
  expect(input.message).not.toContain("another plugin");
});

test("a later plugin's own denial text stays beside our reason", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  host.laterPlugin = (evaluation: Input): void => {
    evaluation.effect = "deny";
    evaluation.message = "Policy bot: refused.";
  };
  const input = shell(harness, { message: M });
  await harness.evaluate(input);
  expect(input).toMatchObject({
    effect: "deny",
    message: `${PLUGIN_NOT_APPROVED} Policy bot: refused.`,
  });
  expect(input.message).not.toContain(M);
});
