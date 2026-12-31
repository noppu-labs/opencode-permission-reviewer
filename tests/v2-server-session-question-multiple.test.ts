import { expect, test } from "bun:test";
import { BRAKE_QUESTION_MS } from "../src/adapters/opencode/v2/server-brake-question.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import {
  STEERING_ASK_MESSAGE,
  steeringAllowBlocked,
  steeringBeforeReview,
} from "../src/modules/review/services/steering-gate.ts";
import { config, decision } from "./helpers.ts";
import { until } from "./poll-until.ts";
import {
  answer,
  CLOSED,
  COMMAND_NOT_APPROVED,
  MODEL_RESOURCE,
  metadata,
  NOT_APPROVED,
  NOT_CLOSED,
  OTHER_QUESTION,
  questionLifecycle,
  REFUSED_BY_RULES,
  requestIDFor,
  reviewable,
  STRICT,
  settled,
  UNANSWERED,
  UNCHECKED_RULES,
} from "./session-question-fixture.ts";
import { COMMAND, keyRequest, REASON } from "./v2-brake-question-host.ts";

const { asking, quietErrors } = questionLifecycle();

test("two requests of one call, one after the other", async () => {
  const { host, harness } = await asking({ config: STRICT });
  const first = reviewable(harness);
  const firstWork = harness.evaluate(first);
  await host.opened(1);
  const firstID = String(metadata(host.asserted[0]).sessionQuestion);
  expect(first).toMatchObject({
    effect: "deny",
    message: STEERING_ASK_MESSAGE,
  });
  await host.reply(answer("per_1", "once"));
  await firstWork;
  expect(first.effect).toBe("allow");
  expect(host.asserted).toHaveLength(1);
  const second = reviewable(harness, {
    resource: "POST /api/session/ses_main/prompt",
    body: '{"text":"x"}',
  });
  const secondWork = harness.evaluate(second);
  await until(() => host.asserted.length === 2, "the second question");
  await host.opened(1);
  const secondID = String(metadata(host.asserted[1]).sessionQuestion);
  expect(firstID).not.toBe(secondID);
  expect(second).toMatchObject({
    effect: "deny",
    message: STEERING_ASK_MESSAGE,
  });
  await host.reply(answer("per_2", "once"));
  await secondWork;
  expect(second.effect).toBe("allow");
  await until(
    async () => (await harness.records().catch(() => [])).length === 2,
    "two audit records",
  );
  expect(await harness.records()).toHaveLength(2);
});

test("both open, yes to the second", async () => {
  const { host, harness } = await asking({ config: STRICT });
  const PROMPT = "POST /api/session/ses_main/prompt";
  const first = reviewable(harness);
  const second = reviewable(harness, {
    resource: PROMPT,
    body: '{"text":"x"}',
  });
  const firstWork = harness.evaluate(first);
  const secondWork = harness.evaluate(second);
  await host.opened(2);
  await host.reply(answer(requestIDFor(host, PROMPT), "once"));
  await secondWork;
  expect(second.effect).toBe("allow");
  expect(second.message).toBeUndefined();
  expect(first).toMatchObject({
    effect: "deny",
    message: STEERING_ASK_MESSAGE,
  });
  expect(await settled(firstWork)).toBe(false);
  const firstID = requestIDFor(host, MODEL_RESOURCE);
  expect(host.pending.has(firstID)).toBe(true);
  await host.reply(answer(firstID, "reject"));
  await firstWork;
  expect(first).toMatchObject({ effect: "deny", message: NOT_APPROVED });
});

test("both open, no to one", async () => {
  const { host, harness } = await asking({ config: STRICT });
  const first = reviewable(harness);
  const second = reviewable(harness);
  const firstWork = harness.evaluate(first);
  const secondWork = harness.evaluate(second);
  await host.opened(2);
  await host.reply(answer("per_1", "reject"));
  await Promise.all([firstWork, secondWork]);
  expect(first).toMatchObject({ effect: "deny", message: NOT_APPROVED });
  expect(second).toMatchObject({ effect: "deny", message: NOT_APPROVED });
  expect(host.pending.size).toBe(0);
});

test("an open brake question and an open session question of two steps", async () => {
  const { host, harness } = await asking({ config: STRICT });
  const PROMPT = "POST /api/session/ses_main/prompt";
  const brakeInput = keyRequest();
  const brakeWork = harness.evaluate(brakeInput);
  const sessionInput = reviewable(harness, {
    resource: PROMPT,
    body: '{"text":"x"}',
    messageID: "msg_api",
    id: "call_2",
  });
  const sessionWork = harness.evaluate(sessionInput);
  await host.opened(2);
  await host.delivered();
  const brakeAsked = host.asserted.find((asked) => asked.action === "shell");
  const sessionAsked = host.asserted.find(
    (asked) => asked.action === "opencode_api",
  );
  expect(brakeAsked?.metadata).toMatchObject({
    required: true,
    brakeQuestion: expect.any(String),
  });
  expect(metadata(brakeAsked)).not.toHaveProperty("sessionQuestion");
  expect(metadata(sessionAsked)).toMatchObject({
    required: true,
    sessionQuestion: expect.any(String),
  });
  expect(metadata(sessionAsked)).not.toHaveProperty("brakeQuestion");
  expect(metadata(sessionAsked).sessionQuestion).not.toBe(
    brakeAsked?.metadata.brakeQuestion,
  );
  expect(
    host.evaluated.find((evaluation) => evaluation.action === "shell")?.message,
  ).toBe(REASON);
  expect(
    host.evaluated.find((evaluation) => evaluation.action === "opencode_api")
      ?.message,
  ).toBe(STEERING_ASK_MESSAGE);
  await host.reply(answer(requestIDFor(host, PROMPT), "once"));
  await sessionWork;
  expect(sessionInput.effect).toBe("allow");
  expect(brakeInput).toMatchObject({ effect: "deny", message: REASON });
  expect(await settled(brakeWork)).toBe(false);
  await host.reply(answer(requestIDFor(host, COMMAND), "reject"));
  await brakeWork;
  expect(brakeInput).toMatchObject({
    effect: "deny",
    message: COMMAND_NOT_APPROVED,
  });
  expect(sessionInput.effect).toBe("allow");
  expect(host.clock.held()).toEqual([]);
});

test("30 minutes without an answer closes a session question", async () => {
  const { host, harness } = await asking({ config: STRICT });
  const input = reviewable(harness);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  expect(host.clock.held()).toEqual([BRAKE_QUESTION_MS]);
  host.clock.fire(BRAKE_QUESTION_MS);
  await work;
  expect(input).toMatchObject({ effect: "deny", message: UNANSWERED });
  expect(host.replies).toEqual([answer(requestID, "reject", UNANSWERED)]);
  expect(host.clock.held()).toEqual([]);
});

test("session.execution.interrupted closes a session question", async () => {
  const { host, harness } = await asking({ config: STRICT });
  const input = reviewable(harness);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  harness.event("ses_main");
  await work;
  expect(input).toMatchObject({ effect: "deny", message: CLOSED });
  expect(host.replies).toEqual([answer(requestID, "reject", CLOSED)]);
  expect(host.pending.size).toBe(0);
  expect(host.clock.held()).toEqual([]);
});

test("the event stream ends closes a session question", async () => {
  quietErrors();
  const { host, harness } = await asking({ config: STRICT });
  const input = reviewable(harness);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  harness.endEvents();
  await work;
  expect(input).toMatchObject({ effect: "deny", message: CLOSED });
  await until(() => host.replies.length === 1, "the closing reply");
  expect(host.replies).toEqual([answer(requestID, "reject", CLOSED)]);
  expect(host.pending.size).toBe(0);
  expect(host.clock.held()).toEqual([]);
});

test("a request that carries the ID of an open session question", async () => {
  const { host, harness } = await asking({ config: STRICT });
  const first = reviewable(harness);
  const firstWork = harness.evaluate(first);
  await host.opened();
  const id = String(metadata(host.asserted[0]).sessionQuestion);
  const other = reviewable(harness, {
    resource: "POST /api/session/ses_main/prompt",
    body: '{"text":"x"}',
    id: "call_2",
    messageID: "msg_2",
  });
  Reflect.set(other, "metadata", {
    ...other.metadata,
    required: true,
    sessionQuestion: id,
  });
  await harness.evaluate(other);
  expect(other).toMatchObject({ effect: "deny", message: OTHER_QUESTION });
  expect(host.asserted).toHaveLength(1);
  const underBrakeKey = reviewable(harness, {
    id: "call_3",
    messageID: "msg_3",
  });
  Reflect.set(underBrakeKey, "metadata", {
    ...underBrakeKey.metadata,
    brakeQuestion: id,
  });
  const thirdWork = harness.evaluate(underBrakeKey);
  await until(() => host.asserted.length === 2, "the second question");
  await host.opened(2);
  expect(underBrakeKey).toMatchObject({
    effect: "deny",
    message: STEERING_ASK_MESSAGE,
  });
  const secondID = String(metadata(host.asserted[1]).sessionQuestion);
  expect(secondID).not.toBe(id);
  harness.event("ses_main");
  await Promise.all([firstWork, thirdWork]);
  expect(first.effect).toBe("deny");
  expect(underBrakeKey.effect).toBe("deny");
});

test("OpenCode's own rules refuse the question before the hook sees it", async () => {
  const { host, harness } = await asking({ config: STRICT });
  host.assertError = Object.assign(
    new Error("Permission denied: opencode_api"),
    { _tag: "Permission.BlockedError" },
  );
  const input = reviewable(harness);
  await harness.evaluate(input);
  expect(input).toMatchObject({
    effect: "deny",
    message: REFUSED_BY_RULES,
  });
  expect(host.asserted).toHaveLength(1);
  expect(host.clock.held()).toEqual([]);
});

test("no session question text names a command or a brake", async () => {
  const { SESSION_TEXTS } = await import(
    "../src/adapters/opencode/v2/server-question-texts.ts"
  );
  const { UNCHECKED_RULES: rulesText } = await import(
    "../src/adapters/opencode/v2/server-session-question.ts"
  );
  expect(SESSION_TEXTS).toEqual({
    key: "sessionQuestion",
    notApproved: NOT_APPROVED,
    refusedByRules: REFUSED_BY_RULES,
    unanswered: UNANSWERED,
    closed: CLOSED,
    otherQuestion: OTHER_QUESTION,
    notClosed: NOT_CLOSED,
  });
  expect(rulesText).toBe(UNCHECKED_RULES);
  const steering = {
    kind: "model",
    ownSession: true,
    shownInFull: true,
  } as const;
  const envelope = (value: object): ReviewEnvelope => value as ReviewEnvelope;
  const balanced = config({ sessionSteeringStrictness: "balanced" });
  const reasons = [
    steeringBeforeReview(
      envelope({ steering, actionEvidenceComplete: true }),
      config({ sessionSteeringStrictness: "strict" }),
    )?.reason,
    steeringBeforeReview(
      envelope({ steering, actionEvidenceComplete: true }),
      config({ sessionSteeringStrictness: "strict", escalationMode: "deny" }),
    )?.reason,
    steeringBeforeReview(
      envelope({ steering, actionEvidenceComplete: false }),
      balanced,
    )?.reason,
    steeringBeforeReview(
      envelope({
        steering: { ...steering, kind: "form-reply" },
        actionEvidenceComplete: true,
      }),
      balanced,
    )?.reason,
    steeringBeforeReview(
      envelope({
        steering: { ...steering, kind: "automation-run" },
        actionEvidenceComplete: true,
      }),
      balanced,
    )?.reason,
    steeringAllowBlocked(
      {
        kind: "allow",
        reason: "ok",
        decision: decision("allow", { user_authorization: "medium" }),
      },
      envelope({ steering, actionEvidenceComplete: true }),
      balanced,
    ),
  ];
  for (const text of [...Object.values(SESSION_TEXTS), rulesText, ...reasons]) {
    expect(typeof text).toBe("string");
    expect(text).not.toMatch(/command/i);
    expect(text).not.toMatch(/brake/i);
  }
});
