// The brake's question when OpenCode's own permission rules refuse its first
// form: a second try in the request's own form, only while the stored call
// still shows the judged command.
import { describe, expect, test } from "bun:test";
import { until } from "./poll-until.ts";
import {
  type Asked,
  COMMAND,
  QuestionHost,
  REASON,
  type ShellRule,
} from "./v2-brake-question-host.ts";
import {
  type FixtureOptions,
  type Input,
  lifecycle,
  type ServerFixture,
} from "./v2-server-fixture.ts";

const { start, quietErrors } = lifecycle();

const NOT_APPROVED =
  "This command was not approved. Do not try it in another form.";
const REFUSED_BY_RULES =
  "OpenCode's own permission rules refused the question about this command, so nobody was asked. Do not try it in another form.";
const CLOSED =
  "The question about this command was closed before anyone answered it.";
const REPLY_WAIT_MS = 2000;
const WHOLE = `cd api && ${COMMAND}`;
const RULES: ShellRule[] = [
  { resource: "*", effect: "deny" },
  { resource: "curl *", effect: "ask" },
];
const JQ_RULES: ShellRule[] = [...RULES, { resource: "jq *", effect: "ask" }];

function storedContext({
  messageID = "msg_tool",
  callID = "call_1",
  command,
  status = "completed",
  input = { command },
}: {
  messageID?: string;
  callID?: string;
  command: string;
  status?: string;
  input?: unknown;
}): unknown[] {
  return [
    { type: "user", id: "msg_user", text: "Run it", time: { created: 2 } },
    {
      type: "assistant",
      id: messageID,
      time: { created: 3 },
      content: [
        { type: "text", text: "Running it" },
        {
          type: "tool",
          id: callID,
          name: "shell",
          state: { status, input },
        },
      ],
    },
  ];
}

function shellRequest(
  command: string,
  resources: string[],
  withSource = true,
): Input {
  return {
    action: "shell",
    agent: "build",
    resources,
    metadata: { command },
    ...(withSource
      ? { source: { type: "tool", messageID: "msg_tool", id: "call_1" } }
      : {}),
    sessionID: "ses_main",
    effect: "ask",
  };
}

function storeTool(harness: ServerFixture, input: unknown): void {
  harness.tool("execute.before", {
    sessionID: "ses_main",
    messageID: "msg_tool",
    id: "call_1",
    input,
  });
}

async function openQuestion(
  command: string,
  resources: string[],
  options: {
    rules?: ShellRule[];
    more?: FixtureOptions;
    context?: unknown[];
  } = {},
): Promise<{
  host: QuestionHost;
  harness: ServerFixture;
  input: Input;
  work: Promise<void>;
  requestID: string;
}> {
  const host = new QuestionHost();
  host.rules = options.rules ?? RULES;
  const harness = host.attach(
    await start(
      host.options({
        ...options.more,
        ...(options.context === undefined
          ? { context: storedContext({ command }) }
          : { context: options.context }),
      }),
    ),
  );
  storeTool(harness, { command });
  const input = shellRequest(command, resources);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  return { host, harness, input, work, requestID };
}

async function refusedOnce(options: {
  command: string;
  resources: string[];
  context: unknown[];
  toolInput?: unknown;
  withoutSource?: boolean;
  more?: FixtureOptions;
}): Promise<{ host: QuestionHost; harness: ServerFixture; input: Input }> {
  const host = new QuestionHost();
  host.rules = RULES;
  const harness = host.attach(
    await start(
      host.options({
        ...options.more,
        context: options.context,
      }),
    ),
  );
  storeTool(harness, options.toolInput ?? { command: options.command });
  const input = shellRequest(
    options.command,
    options.resources,
    !options.withoutSource,
  );
  await harness.evaluate(input);
  expect(host.asserted).toHaveLength(1);
  expect(input).toMatchObject({
    effect: "deny",
    message: REFUSED_BY_RULES,
  });
  expect(host.pending.size).toBe(0);
  expect(host.clock.held()).toEqual([]);
  return { host, harness, input };
}

/** A request whose stored-call read is held open after the first refusal. */
async function heldStoredCallRead(): Promise<{
  host: QuestionHost;
  harness: ServerFixture;
  input: Input;
  work: Promise<void>;
  endRead: () => void;
}> {
  const host = new QuestionHost();
  host.rules = RULES;
  const contextMessages = storedContext({ command: WHOLE });
  let reading = false;
  let finishRead!: (value: unknown[]) => void;
  const read = new Promise<unknown[]>((resolve) => {
    finishRead = resolve;
  });
  const harness = host.attach(
    await start(
      host.options({
        context: contextMessages,
        sessionContext: () => {
          if (host.asserted.length === 1) {
            reading = true;
            return read;
          }
          return Promise.resolve(contextMessages);
        },
      }),
    ),
  );
  storeTool(harness, { command: WHOLE });
  const input = shellRequest(WHOLE, [COMMAND]);
  const work = harness.evaluate(input);
  await until(() => reading, "the stored call read");
  return {
    host,
    harness,
    input,
    work,
    endRead: () => finishRead(contextMessages),
  };
}

async function settled(work: Promise<void>): Promise<boolean> {
  return Promise.race([work.then(() => true), Bun.sleep(5).then(() => false)]);
}

describe("a question OpenCode's own rules refuse", () => {
  const CASES: [string, string, string[]][] = [
    ["a command after cd", `cd api && ${COMMAND}`, [COMMAND]],
    [
      "a variable assignment first",
      `U=https://a.example; ${COMMAND} "$U"`,
      [`${COMMAND} "$U"`],
    ],
    ["a for loop", `for i in 1 2; do ${COMMAND}; done`, [COMMAND]],
    ["a subshell", `( ${COMMAND} )`, [COMMAND]],
    ["a command substitution", `OUT=$(${COMMAND})`, [COMMAND]],
    ["a comment line before", `# a note\n${COMMAND}`, [COMMAND]],
  ];

  test.each(CASES)(
    "asks again in the request's own form for %s",
    async (_name, command, resources) => {
      const { host, input, work, requestID } = await openQuestion(
        command,
        resources,
      );
      expect(host.asserted).toHaveLength(2);
      const [first, second] = host.asserted as [Asked, Asked];
      const questionID = first.metadata.brakeQuestion;
      expect(first).toMatchObject({
        resources: [command],
        metadata: { required: true, brakeQuestion: questionID, command },
        source: { type: "tool", messageID: "msg_tool", id: questionID },
      });
      expect(first.metadata).not.toHaveProperty("input");
      expect(second).toEqual({
        sessionID: "ses_main",
        agent: "build",
        action: "shell",
        resources,
        metadata: {
          required: true,
          brakeQuestion: questionID,
          command,
          input: { command },
        },
        source: { type: "tool", messageID: "msg_tool", id: "call_1" },
      });
      expect(second.metadata.brakeQuestion).toBe(questionID);
      expect(host.evaluated).toMatchObject([
        { effect: "ask", message: REASON },
      ]);
      expect(input).toMatchObject({ effect: "deny", message: REASON });
      await host.reply({
        sessionID: "ses_main",
        requestID,
        decision: "once",
      });
      await work;
      expect(input.effect).toBe("allow");
      expect(input.message).toBeUndefined();
      expect(host.clock.held()).toEqual([]);
    },
  );

  test("a no to the second question refuses with the known text", async () => {
    const { input, host, work, requestID } = await openQuestion(WHOLE, [
      COMMAND,
    ]);
    expect(host.asserted).toHaveLength(2);
    await host.reply({
      sessionID: "ses_main",
      requestID,
      decision: "reject",
    });
    await work;
    expect(input).toMatchObject({
      effect: "deny",
      message: NOT_APPROVED,
    });
  });

  test("asks once when the rules ask about the whole pipeline", async () => {
    const command = `${COMMAND} | jq .`;
    const { host, input, work, requestID } = await openQuestion(
      command,
      [COMMAND, "jq ."],
      { rules: JQ_RULES },
    );
    expect(host.asserted).toHaveLength(1);
    expect(host.asserted[0]).toMatchObject({
      resources: [command],
      metadata: {
        required: true,
        command,
        brakeQuestion: host.asserted[0]?.metadata.brakeQuestion,
      },
      source: {
        type: "tool",
        messageID: "msg_tool",
        id: host.asserted[0]?.metadata.brakeQuestion,
      },
    });
    expect(input).toMatchObject({ effect: "deny", message: REASON });
    await host.reply({
      sessionID: "ses_main",
      requestID,
      decision: "once",
    });
    await work;
    expect(input.effect).toBe("allow");
  });

  test("asks once when the rules ask about a command with a redirect", async () => {
    const command = `${COMMAND} > out.json`;
    const { host, input, work, requestID } = await openQuestion(command, [
      COMMAND,
    ]);
    expect(host.asserted).toHaveLength(1);
    expect(host.asserted[0]).toMatchObject({
      resources: [command],
      metadata: { required: true, command },
      source: {
        type: "tool",
        messageID: "msg_tool",
        id: host.asserted[0]?.metadata.brakeQuestion,
      },
    });
    expect(input).toMatchObject({ effect: "deny", message: REASON });
    await host.reply({
      sessionID: "ses_main",
      requestID,
      decision: "once",
    });
    await work;
    expect(input.effect).toBe("allow");
  });
});

describe("no second try when the request is not about the shown command", () => {
  test.each<[string, string[]]>([
    [
      "the request names another command than the tool call",
      ["curl https://b.example/status"],
    ],
    [
      "only one of two resources is part of the command",
      [COMMAND, "curl https://b.example/status"],
    ],
    ["the request has no resources", []],
    ["a resource is empty", [COMMAND, ""]],
  ])("%s", async (_name, resources) => {
    await refusedOnce({
      command: WHOLE,
      resources,
      context: storedContext({ command: WHOLE }),
    });
  });
});

describe("no second try when the stored call does not show the command", () => {
  test.each<[string, unknown[]]>([
    [
      "the stored call holds another command",
      storedContext({ command: WHOLE, input: { command: "printf safe" } }),
    ],
    [
      "the stored message is missing",
      [{ type: "user", id: "msg_user", text: "Run it", time: { created: 2 } }],
    ],
    [
      "the stored message has another ID",
      storedContext({ command: WHOLE, messageID: "msg_other" }),
    ],
    [
      "the stored tool part is missing",
      storedContext({ command: WHOLE, callID: "call_other" }),
    ],
    [
      "the stored tool part is still streaming",
      storedContext({ command: WHOLE, status: "streaming" }),
    ],
  ])("%s", async (_name, context) => {
    await refusedOnce({
      command: WHOLE,
      resources: [COMMAND],
      context,
    });
  });

  test("the session has a parent", async () => {
    await refusedOnce({
      command: WHOLE,
      resources: [COMMAND],
      context: storedContext({ command: WHOLE }),
      more: { parentID: "ses_parent" },
    });
  });

  test("the session lookup fails", async () => {
    quietErrors();
    await refusedOnce({
      command: WHOLE,
      resources: [COMMAND],
      context: storedContext({ command: WHOLE }),
      more: { sessionError: new Error("no session") },
    });
  });

  test("the session context read fails", async () => {
    quietErrors();
    await refusedOnce({
      command: WHOLE,
      resources: [COMMAND],
      context: storedContext({ command: WHOLE }),
      more: { sessionContext: () => Promise.reject(new Error("no context")) },
    });
  });

  test("the session context never answers", async () => {
    quietErrors();
    const started = Date.now();
    await refusedOnce({
      command: WHOLE,
      resources: [COMMAND],
      context: storedContext({ command: WHOLE }),
      more: { sessionContext: () => new Promise<unknown[]>(() => {}) },
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1900);
  }, 5000);

  test("the request has no source", async () => {
    const { host } = await refusedOnce({
      command: WHOLE,
      resources: [COMMAND],
      context: storedContext({ command: WHOLE }),
      withoutSource: true,
    });
    expect(host.asserted[0]).not.toHaveProperty("source");
  });

  test("the request's action is not shell", async () => {
    const host = new QuestionHost();
    host.rules = RULES;
    // A refusal by the host's rules, before the hook sees the question.
    host.assertError = Object.assign(new Error("Permission denied: bash"), {
      _tag: "Tool.Error",
      error: { _tag: "Permission.BlockedError" },
    });
    const harness = host.attach(
      await start(
        host.options({
          context: storedContext({ command: WHOLE }),
        }),
      ),
    );
    storeTool(harness, { command: WHOLE });
    const input = { ...shellRequest(WHOLE, [COMMAND]), action: "bash" };
    await harness.evaluate(input);
    expect(host.asserted).toHaveLength(1);
    expect(input).toMatchObject({
      effect: "deny",
      message: REFUSED_BY_RULES,
    });
  });

  test("the request comes from a script", async () => {
    const script = { code: WHOLE, language: "bash" };
    await refusedOnce({
      command: WHOLE,
      resources: [COMMAND],
      context: storedContext({ command: WHOLE, input: script }),
      toolInput: script,
    });
  });
});

describe("interrupts and changes while the stored call is read", () => {
  test("an interrupt closes the question and no second try follows", async () => {
    const { host, harness, input, work, endRead } = await heldStoredCallRead();
    harness.event("ses_main");
    await work;
    expect(input).toMatchObject({ effect: "deny", message: CLOSED });
    endRead();
    await Bun.sleep(5);
    host.clock.fire();
    await Bun.sleep(5);
    expect(host.asserted).toHaveLength(1);
    expect(host.clock.held()).toEqual([]);
    expect(host.pending.size).toBe(0);
    expect(host.replies).toEqual([]);
  });

  test("a request whose resources change during the read gets no second try", async () => {
    const { host, input, work, endRead } = await heldStoredCallRead();
    Reflect.set(input, "resources", ["printf safe"]);
    endRead();
    await work;
    expect(host.asserted).toHaveLength(1);
    expect(input).toMatchObject({
      effect: "deny",
      message: REFUSED_BY_RULES,
    });
  });
});

describe("refusals that are not from OpenCode's own rules", () => {
  test("a deny by another plugin's hook keeps the old text and asks once", async () => {
    const host = new QuestionHost();
    host.rules = RULES;
    host.laterPlugin = (evaluation: Input): void => {
      evaluation.effect = "deny";
    };
    const harness = host.attach(
      await start(
        host.options({
          context: storedContext({ command: COMMAND }),
        }),
      ),
    );
    storeTool(harness, { command: COMMAND });
    const input = shellRequest(COMMAND, [COMMAND]);
    await harness.evaluate(input);
    expect(host.asserted).toHaveLength(1);
    expect(input).toMatchObject({
      effect: "deny",
      message: `${NOT_APPROVED} ${REASON}`,
    });
  });

  test("the host's rules refusing the second try too give two asserts and no third", async () => {
    const host = new QuestionHost();
    host.rules = RULES;
    const harness = host.attach(
      await start(
        host.options({
          context: storedContext({ command: WHOLE }),
        }),
      ),
    );
    storeTool(harness, { command: WHOLE });
    const input = shellRequest(WHOLE, [WHOLE]);
    await harness.evaluate(input);
    expect(host.asserted).toHaveLength(2);
    expect(host.asserted[1]).toMatchObject({
      resources: [WHOLE],
      metadata: { required: true, command: WHOLE },
      source: { type: "tool", messageID: "msg_tool", id: "call_1" },
    });
    expect(input).toMatchObject({
      effect: "deny",
      message: REFUSED_BY_RULES,
    });
  });
});

describe("the yes to a second question", () => {
  test("counts only for the open request with the second subject", async () => {
    const { host, input, work, requestID } = await openQuestion(WHOLE, [
      COMMAND,
    ]);
    const questionID = host.asserted[0]?.metadata.brakeQuestion;
    host.send("permission.asked", {
      id: "per_first_subject",
      sessionID: "ses_main",
      action: "shell",
      resources: [WHOLE],
      metadata: { required: true, brakeQuestion: questionID, command: WHOLE },
      source: host.asserted[1]?.source,
    });
    await host.delivered();
    host.send("permission.replied", {
      sessionID: "ses_main",
      requestID: "per_first_subject",
      reply: "once",
    });
    await host.delivered();
    host.reports = "never";
    await host.reply({
      sessionID: "ses_main",
      requestID,
      decision: "once",
    });
    expect(await settled(work)).toBe(false);
    await host.clock.fireNext(REPLY_WAIT_MS);
    await work;
    expect(input).toMatchObject({
      effect: "deny",
      message: NOT_APPROVED,
    });
  });
});
