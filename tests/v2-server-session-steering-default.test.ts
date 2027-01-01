// What a session change gets when nothing is set: the main session's model
// reviews it, and an unclear allow of a session change goes to the user.
import { expect, test } from "bun:test";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import type { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import { sessionModelUnavailable } from "../src/modules/review/services/session-reviewer.ts";
import { decision } from "./helpers.ts";
import {
  ALLOW_MEDIUM,
  answer,
  metadata,
  NOT_APPROVED,
  NOT_CLEAR,
  questionLifecycle,
  reviewable,
} from "./session-question-fixture.ts";
import type { FixtureOptions, SessionOverride } from "./v2-server-fixture.ts";

const { asking } = questionLifecycle();

const MAIN = "fixture/model-a";
const CHILD = "fixture/model-b";
const SESSIONS: Record<string, SessionOverride> = {
  ses_main: { model: MAIN },
  ses_child: { model: CHILD, parentID: "ses_main" },
};
const ALLOW_HIGH: ReviewExecutionResult = {
  kind: "allow",
  reason: "Fixture decision",
  decision: decision("allow"),
  decisionSource: "llm-reviewer",
};
const UNKNOWN_MODEL =
  'This session\'s model is not known, so nothing reviewed this request. Write a message in your session, or set "model" in ~/.config/opencode/permission-reviewer.jsonc and restart OpenCode.';
const SYSTEM_ONE_MODEL = `The session's model "opencode/jev-1.13-free" is a System One model, and only a chat model can review when the reviewer follows the session. Switch the session's model or set "model" in ~/.config/opencode/permission-reviewer.jsonc and restart OpenCode.`;

/** The options of a test whose review records the model the plugin chose. */
function choosing(
  chosen: string[],
  result: ReviewExecutionResult = ALLOW_HIGH,
  more: FixtureOptions = {},
): FixtureOptions {
  return {
    sessions: SESSIONS,
    ...more,
    config: { ...DEFAULT_CONFIG, ...more.config },
    review: async (
      _evidence: ReviewEnvelope,
      attempt: ReviewAttempt,
    ): Promise<ReviewExecutionResult> => {
      chosen.push(attempt.reviewer?.model ?? "no model");
      return result;
    },
  };
}

test("with nothing set, a clear model switch of the main session is reviewed by the session's model", async () => {
  const chosen: string[] = [];
  const { host, harness } = await asking(choosing(chosen));
  const input = reviewable(harness);
  await harness.evaluate(input);
  expect(harness.reviews()).toBe(1);
  expect(chosen).toEqual([MAIN]);
  expect(input.effect).toBe("allow");
  expect(input.message).toBeUndefined();
  expect(host.asserted).toEqual([]);
  // The fixture keeps its own audit file and budget under the defaults.
  await harness.dispose();
  expect(await harness.records()).toMatchObject([
    { outcome: "allow", reviewerModel: MAIN },
  ]);
});

test.each(["once", "reject"] as const)(
  "with nothing set, an unclear model switch of the main session waits for the user and %s decides",
  async (reply) => {
    const chosen: string[] = [];
    const { host, harness } = await asking(choosing(chosen, ALLOW_MEDIUM));
    const input = reviewable(harness);
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    await host.delivered();
    expect(harness.reviews()).toBe(1);
    expect(chosen).toEqual([MAIN]);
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

test.each([
  ["the main session's model", "POST /api/session/ses_main/model"],
  ["its own model", "POST /api/session/ses_child/model"],
] as const)(
  "with nothing set, a subagent's change of %s is reviewed by the main session's model",
  async (_target, resource) => {
    const chosen: string[] = [];
    const { host, harness } = await asking(choosing(chosen));
    const input = reviewable(harness, { sessionID: "ses_child", resource });
    await harness.evaluate(input);
    expect(harness.reviews()).toBe(1);
    expect(chosen).toEqual([MAIN]);
    expect(input.effect).toBe("allow");
    expect(host.asserted).toEqual([]);
  },
);

test("with nothing set, a subagent's unclear change is asked in the subagent", async () => {
  const chosen: string[] = [];
  const { host, harness } = await asking(choosing(chosen, ALLOW_MEDIUM));
  const input = reviewable(harness, { sessionID: "ses_child" });
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  await host.delivered();
  expect(harness.reviews()).toBe(1);
  expect(chosen).toEqual([MAIN]);
  expect(host.asserted[0]?.sessionID).toBe("ses_child");
  expect(metadata(host.asserted[0]).required).toBe(true);
  expect(host.evaluated[0]).toMatchObject({
    effect: "ask",
    message: NOT_CLEAR,
  });
  await host.reply(answer(requestID, "once", undefined, "ses_child"));
  await work;
  expect(input.effect).toBe("allow");
});

const NO_REVIEWER: readonly {
  readonly name: string;
  readonly more: FixtureOptions;
  readonly reason: string;
}[] = [
  {
    name: "a model only the project sets up",
    more: {
      sessions: { ses_main: { model: "projectonly/model-p" } },
      modelFacts: async () => ({ listed: false }),
    },
    reason: sessionModelUnavailable("projectonly/model-p"),
  },
  {
    name: "a System One model",
    more: { sessions: { ses_main: { model: "opencode/jev-1.13-free" } } },
    reason: SYSTEM_ONE_MODEL,
  },
  {
    name: "a session without a known model",
    more: { sessions: { ses_main: {} } },
    reason: UNKNOWN_MODEL,
  },
  {
    name: "a start that is not known",
    more: {
      sessions: {
        ses_main: {
          model: MAIN,
          context: [
            {
              type: "user",
              id: "msg_automation",
              text: "Scheduled.",
              time: { created: 2 },
              metadata: { automation: { id: "aut_1" } },
            },
          ],
        },
      },
    },
    reason: UNKNOWN_MODEL,
  },
];

test.each(NO_REVIEWER)(
  "$name cannot review: no review and the user is asked",
  async ({ more, reason }) => {
    const chosen: string[] = [];
    const { host, harness } = await asking(choosing(chosen, ALLOW_HIGH, more));
    const input = reviewable(harness);
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    await host.delivered();
    expect(harness.reviews()).toBe(0);
    expect(chosen).toEqual([]);
    expect(metadata(host.asserted[0]).required).toBe(true);
    expect(host.evaluated[0]).toMatchObject({ effect: "ask", message: reason });
    expect(input).toMatchObject({ effect: "deny", message: reason });
    await host.reply(answer(requestID, "reject"));
    await work;
    expect(input).toMatchObject({ effect: "deny", message: NOT_APPROVED });
  },
);

test.each(NO_REVIEWER)(
  "$name cannot review with escalationMode deny: denied without a question",
  async ({ more, reason }) => {
    const chosen: string[] = [];
    const { host, harness } = await asking(
      choosing(chosen, ALLOW_HIGH, {
        ...more,
        config: { escalationMode: "deny" },
      }),
    );
    const input = reviewable(harness);
    await harness.evaluate(input);
    expect(harness.reviews()).toBe(0);
    expect(chosen).toEqual([]);
    expect(host.asserted).toEqual([]);
    expect(input).toMatchObject({ effect: "deny", message: reason });
  },
);
