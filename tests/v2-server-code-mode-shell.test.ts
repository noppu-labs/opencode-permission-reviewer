import { expect, test } from "bun:test";
import { ALLOW_NOT_ENOUGH } from "../src/modules/review/services/plugin-question-gate.ts";
import { until } from "./poll-until.ts";
import {
  answer,
  metadata,
  questionLifecycle,
  UUID,
} from "./session-question-fixture.ts";
import type { Input, ServerFixture } from "./v2-server-fixture.ts";

const { asking } = questionLifecycle();

const SESSION = "ses_main";
const MESSAGE_ID = "msg_tool";
const CALL_ID = "call_1";
const NESTED_CALL_ID = "call_nested";
const COMMAND_TEXT = "printf safe";
const RESOURCE = "printf *";
const CODE = 'const marker = "x";';
const NESTED_COMMAND = "make release || *";
const ESCAPED_COMMAND = 'echo "`make \\"x\\" rel`" || *';
const ESCAPED_RESOURCES = ['echo "`make \\"x\\" rel`"', 'make "x" rel', "*"];
const M = "Local guard: confirm.";
const PREFIX = " Message from another plugin: ";
const SHOWN = `${ALLOW_NOT_ENOUGH}${PREFIX}${M}`;
const INCOMPLETE =
  "Automatic approval is blocked: a material part of the pending action was elided, truncated or hidden by secret redaction in the reviewer evidence, so the model judged an incomplete view of the action.";
const STRICT_OTHER = { otherPluginAskStrictness: "strict" } as const;

interface ToolEvent {
  readonly sessionID?: string | undefined;
  readonly messageID?: string | undefined;
  readonly id?: string | undefined;
  readonly tool?: string | undefined;
  readonly input: unknown;
}

function toolEvent({
  sessionID = SESSION,
  messageID = MESSAGE_ID,
  id = CALL_ID,
  tool = "shell",
  input,
}: ToolEvent): Record<string, unknown> {
  return { sessionID, messageID, id, tool, input };
}

interface ShellOptions {
  readonly message?: string;
  readonly resources?: readonly string[];
  readonly source?: boolean;
  readonly metadata?: Record<string, unknown>;
  readonly toolInput?: unknown;
  readonly tool?: string;
}

function shell(harness: ServerFixture, options: ShellOptions = {}): Input {
  const {
    message,
    resources = [RESOURCE],
    source = true,
    metadata,
    toolInput = { command: COMMAND_TEXT },
    tool = "shell",
  } = options;
  if (source)
    harness.tool("execute.before", toolEvent({ tool, input: toolInput }));
  return {
    sessionID: SESSION,
    agent: "build",
    action: "shell",
    resources: [...resources],
    ...(metadata === undefined ? {} : { metadata }),
    ...(source
      ? { source: { type: "tool", messageID: MESSAGE_ID, id: CALL_ID } }
      : {}),
    effect: "ask",
    ...(message === undefined ? {} : { message }),
  };
}

interface NestedOptions {
  readonly messageID?: string | undefined;
  readonly sessionID?: string | undefined;
  readonly tool?: string | undefined;
  readonly command?: string | undefined;
}

function codeMode(
  harness: ServerFixture,
  resources: readonly string[],
  nested: NestedOptions = {},
): Input {
  const input = shell(harness, {
    resources,
    toolInput: { code: CODE },
    tool: "execute",
    message: M,
  });
  harness.tool(
    "execute.before",
    toolEvent({
      id: NESTED_CALL_ID,
      messageID: nested.messageID,
      sessionID: nested.sessionID,
      tool: nested.tool,
      input: { command: nested.command ?? NESTED_COMMAND },
    }),
  );
  return input;
}

const OPEN_QUESTION_CASES: readonly {
  readonly name: string;
  readonly input: (harness: ServerFixture) => Input;
  readonly shown?: string;
}[] = [
  {
    name: "a shell command without a source and not unattended",
    input: (harness: ServerFixture): Input =>
      shell(harness, {
        source: false,
        metadata: { command: COMMAND_TEXT },
        message: M,
      }),
  },
  {
    name: "Code Mode's execute with a * resource after its command",
    input: (harness: ServerFixture): Input =>
      codeMode(harness, ["make release", "*"]),
    shown: `${INCOMPLETE}${PREFIX}${M}`,
  },
  {
    name: "Code Mode's execute with a * resource before its command",
    input: (harness: ServerFixture): Input =>
      codeMode(harness, ["*", "make release"]),
    shown: `${INCOMPLETE}${PREFIX}${M}`,
  },
  {
    name: "Code Mode's execute with escaped quotes inside backticks",
    input: (harness: ServerFixture): Input =>
      codeMode(harness, ESCAPED_RESOURCES, { command: ESCAPED_COMMAND }),
    shown: `${INCOMPLETE}${PREFIX}${M}`,
  },
];

test.each(OPEN_QUESTION_CASES)(
  "$name opens our own question",
  async ({ input: makeInput, shown = SHOWN }) => {
    const { host, harness } = await asking({ config: STRICT_OTHER });
    const input = makeInput(harness);
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    expect(host.asserted).toHaveLength(1);
    expect(metadata(host.asserted[0])).toMatchObject({
      required: true,
      pluginQuestion: expect.stringMatching(UUID),
    });
    expect(host.evaluated[0]).toMatchObject({ effect: "ask", message: shown });
    await host.reply(answer(requestID, "once"));
    await work;
    expect(input.effect).toBe("allow");
  },
);

const ORDINARY_CASES: readonly {
  readonly name: string;
  readonly input: (harness: ServerFixture) => Input;
}[] = [
  {
    name: "a nested shell call that already finished",
    input: (harness: ServerFixture): Input => {
      const input = codeMode(harness, ["make release", "*"]);
      harness.tool(
        "execute.after",
        toolEvent({
          id: NESTED_CALL_ID,
          input: { command: NESTED_COMMAND },
        }),
      );
      return input;
    },
  },
  {
    name: "a nested shell call of another message",
    input: (harness: ServerFixture): Input =>
      codeMode(harness, ["make release", "*"], { messageID: "msg_other" }),
  },
  {
    name: "a nested shell call of another session",
    input: (harness: ServerFixture): Input =>
      codeMode(harness, ["make release", "*"], { sessionID: "ses_other" }),
  },
  {
    name: "a nested call of another tool with a command",
    input: (harness: ServerFixture): Input =>
      codeMode(harness, ["make release", "*"], { tool: "grep" }),
  },
  {
    name: "a nested command that holds another resource but no *",
    input: (harness: ServerFixture): Input =>
      codeMode(harness, ["make release", "*"], { command: "make release" }),
  },
  {
    name: "a nested command that holds * but no other resource",
    input: (harness: ServerFixture): Input =>
      codeMode(harness, ["make release", "*"], { command: "*" }),
  },
  {
    name: "the single resource * with a nested shell command",
    input: (harness: ServerFixture): Input => codeMode(harness, ["*"]),
  },
  {
    name: "a source that is not execute, beside an open shell call",
    input: (harness: ServerFixture): Input => {
      const input = shell(harness, {
        resources: ["*", "make release"],
        toolInput: { action: { type: "code", code: CODE } },
        tool: "automation_create",
        message: M,
      });
      harness.tool(
        "execute.before",
        toolEvent({ id: NESTED_CALL_ID, input: { command: NESTED_COMMAND } }),
      );
      return input;
    },
  },
  {
    name: "a * resource with another and no source",
    input: (harness: ServerFixture): Input => {
      const input = shell(harness, {
        resources: ["*", "make release"],
        source: false,
        message: M,
      });
      harness.tool(
        "execute.before",
        toolEvent({ input: { command: NESTED_COMMAND } }),
      );
      return input;
    },
  },
];

test.each(ORDINARY_CASES)(
  "stays an ordinary question: $name",
  async ({ input: makeInput }) => {
    const { host, harness } = await asking({ config: STRICT_OTHER });
    const input = makeInput(harness);
    await harness.evaluate(input);
    expect(host.asserted).toEqual([]);
    expect(input).toMatchObject({
      effect: "ask",
      message: `${INCOMPLETE}${PREFIX}${M}`,
    });
    await until(
      async () => (await harness.records().catch(() => [])).length > 0,
      "the audit record",
    );
    const records = await harness.records();
    expect(records[0]?.resolution).not.toBe("plugin-question");
  },
);
