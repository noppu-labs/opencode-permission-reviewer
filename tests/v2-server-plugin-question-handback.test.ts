import { expect, test } from "bun:test";
import { BRAKE_TEXTS } from "../src/adapters/opencode/v2/server-question-texts.ts";
import { ALLOW_NOT_ENOUGH } from "../src/modules/review/services/plugin-question-gate.ts";
import { until } from "./poll-until.ts";
import {
  answer,
  COMMAND_NOT_APPROVED,
  metadata,
  NOT_APPROVED,
  questionLifecycle,
  reviewable,
  STRICT,
} from "./session-question-fixture.ts";
import { keyRequest } from "./v2-brake-question-host.ts";
import type { Input, ServerFixture } from "./v2-server-fixture.ts";

const { asking, quietErrors } = questionLifecycle();

const SESSION = "ses_main";
const MESSAGE_ID = "msg_tool";
const CALL_ID = "call_1";
const COMMAND_TEXT = "printf safe";
const RESOURCE = "printf *";
const M = "Local guard: confirm.";
const PREFIX = " Message from another plugin: ";
const SHOWN = `${ALLOW_NOT_ENOUGH}${PREFIX}${M}`;
const REPLY_WAIT_MS = 2000;
const STRICT_OTHER = { otherPluginAskStrictness: "strict" } as const;
const CHANGED_ACTION = "Pending action changed during its review";

function shell(harness: ServerFixture, message: string): Input {
  harness.tool("execute.before", {
    sessionID: SESSION,
    messageID: MESSAGE_ID,
    id: CALL_ID,
    tool: "shell",
    input: { command: COMMAND_TEXT },
  });
  return {
    sessionID: SESSION,
    agent: "build",
    action: "shell",
    resources: [RESOURCE],
    source: { type: "tool", messageID: MESSAGE_ID, id: CALL_ID },
    effect: "ask",
    message,
  };
}

test("a later plugin's allow of our question hands the request back as ordinary", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  host.laterPlugin = (evaluation: Input): void => {
    evaluation.effect = "allow";
  };
  const input = shell(harness, M);
  const work = harness.evaluate(input);
  await host.clock.fireNext(REPLY_WAIT_MS);
  await work;
  expect(input).toMatchObject({ effect: "ask", message: SHOWN });
  expect(host.asserted).toHaveLength(1);
  expect(host.pending.size).toBe(0);
  expect(host.clock.held()).toEqual([]);
});

test("a later plugin's allow of our question with a changed tool input is refused", async () => {
  const event: Record<string, unknown> = {
    sessionID: SESSION,
    messageID: MESSAGE_ID,
    id: CALL_ID,
    tool: "shell",
    input: { command: COMMAND_TEXT },
  };
  const { host, harness } = await asking({ config: STRICT_OTHER });
  harness.tool("execute.before", event);
  host.laterPlugin = (evaluation: Input): void => {
    evaluation.effect = "allow";
  };
  const input: Input = {
    sessionID: SESSION,
    agent: "build",
    action: "shell",
    resources: [RESOURCE],
    metadata: { command: COMMAND_TEXT },
    source: { type: "tool", messageID: MESSAGE_ID, id: CALL_ID },
    effect: "ask",
    message: M,
  };
  const work = harness.evaluate(input);
  await until(
    () => host.clock.held().includes(REPLY_WAIT_MS),
    "the reply timer",
  );
  event.input = { command: "printf changed" };
  host.clock.fire(REPLY_WAIT_MS);
  await work;
  expect(input).toMatchObject({ effect: "deny", message: CHANGED_ACTION });
});

test("a later plugin's allow of the brake's question leaves it refused", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  host.laterPlugin = (evaluation: Input): void => {
    evaluation.effect = "allow";
  };
  const input = keyRequest();
  const work = harness.evaluate(input);
  await host.clock.fireNext(REPLY_WAIT_MS);
  await work;
  expect(input).toMatchObject({
    effect: "deny",
    message: BRAKE_TEXTS.notApproved,
  });
});

test("a later plugin's allow of a session question leaves it refused", async () => {
  const { host, harness } = await asking({
    config: { ...STRICT, otherPluginAskStrictness: "strict" },
  });
  host.laterPlugin = (evaluation: Input): void => {
    evaluation.effect = "allow";
  };
  const input = reviewable(harness, { effect: "ask" });
  Object.assign(input, { message: M });
  const work = harness.evaluate(input);
  await host.clock.fireNext(REPLY_WAIT_MS);
  await work;
  expect(input).toMatchObject({ effect: "deny", message: NOT_APPROVED });
});

test("without permission.asked, a yes whose events come after the wait leaves an ordinary question", async () => {
  const errors = quietErrors();
  const { host, harness } = await asking({ config: STRICT_OTHER });
  host.announces = false;
  host.reports = "never";
  const input = shell(harness, M);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  await host.reply(answer(requestID, "once"));
  await host.clock.fireNext(REPLY_WAIT_MS);
  await work;
  expect(input).toMatchObject({ effect: "ask", message: SHOWN });
  const id = String(metadata(host.asserted[0]).pluginQuestion);
  host.send("permission.asked", {
    id: requestID,
    sessionID: SESSION,
    action: "shell",
    resources: [RESOURCE],
    metadata: { required: true, pluginQuestion: id },
    source: input.source,
  });
  host.send("permission.replied", {
    sessionID: SESSION,
    requestID,
    reply: "once",
  });
  await host.delivered();
  expect(input).toMatchObject({ effect: "ask", message: SHOWN });
  expect(host.replies).toHaveLength(1);
  expect(errors).not.toHaveBeenCalled();
});

test("a question that was asked and answered with yes without a reply event is refused", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  host.reports = "never";
  const input = shell(harness, M);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  await host.reply(answer(requestID, "once"));
  await host.clock.fireNext(REPLY_WAIT_MS);
  await work;
  expect(input).toMatchObject({
    effect: "deny",
    message: COMMAND_NOT_APPROVED,
  });
});

test("without permission.asked, a no is still refused", async () => {
  const { host, harness } = await asking({ config: STRICT_OTHER });
  host.announces = false;
  host.reports = "never";
  const input = shell(harness, M);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  await host.reply(answer(requestID, "reject"));
  await work;
  expect(input).toMatchObject({
    effect: "deny",
    message: COMMAND_NOT_APPROVED,
  });
});

type End = (harness: ServerFixture) => Promise<void> | void;
const interrupt: End = (harness: ServerFixture): void => {
  harness.event(SESSION);
};
const loseEvents: End = (harness: ServerFixture): void => {
  harness.endEvents();
};
const shutDown: End = (harness: ServerFixture): Promise<void> =>
  harness.dispose();

test.each([
  ["interrupted", interrupt],
  ["cut off from the event stream", loseEvents],
  ["shut down", shutDown],
] as const)(
  "a later plugin's allow of our question that is then %s is denied with the closed text and leaves no timer",
  async (_name, end) => {
    const { host, harness } = await asking({ config: STRICT_OTHER });
    host.laterPlugin = (evaluation: Input): void => {
      evaluation.effect = "allow";
    };
    const input = shell(harness, M);
    const work = harness.evaluate(input);
    await until(
      () => host.clock.held().includes(REPLY_WAIT_MS),
      "the reply timer",
    );
    await end(harness);
    await work;
    expect(input).toMatchObject({
      effect: "deny",
      message: BRAKE_TEXTS.closed,
    });
    expect(host.clock.held()).toEqual([]);
  },
);
