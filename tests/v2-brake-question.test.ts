import { describe, expect, test } from "bun:test";
import { BRAKE_QUESTION_MS } from "../src/adapters/opencode/v2/server-brake-question.ts";
import { until } from "./poll-until.ts";
import {
  type Asked,
  COMMAND,
  keyRequest,
  QuestionHost,
  REASON,
} from "./v2-brake-question-host.ts";
import {
  type FixtureOptions,
  type Input,
  lifecycle,
  type ServerFixture,
} from "./v2-server-fixture.ts";

const { start, held, release, quietErrors } = lifecycle();

const NOT_APPROVED =
  "This command was not approved. Do not try it in another form.";
const CLOSED =
  "The question about this command was closed before anyone answered it.";
const OTHER_QUESTION =
  "This request carries the ID of another question of the emergency brake, so it was refused.";
const UNANSWERED =
  "Nobody answered the question about this command within 30 minutes.";
const REPLY_WAIT_MS = 2000;
const CLOSING_PAUSE_MS = 200;

async function asking(
  more: FixtureOptions = {},
): Promise<{ host: QuestionHost; harness: ServerFixture }> {
  const host = new QuestionHost();
  const harness = host.attach(await start(host.options(more)));
  return { host, harness };
}

/** Evaluates a request and waits until its question is open. */
async function openQuestion(
  more: FixtureOptions = {},
  input: Input = keyRequest(),
): Promise<{
  host: QuestionHost;
  harness: ServerFixture;
  input: Input;
  work: Promise<void>;
  requestID: string;
}> {
  const { host, harness } = await asking(more);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  return { host, harness, input, work, requestID };
}

function answer(
  requestID: string,
  decision: "once" | "always" | "reject",
  message?: string,
): Parameters<QuestionHost["reply"]>[0] {
  return {
    sessionID: "ses_main",
    requestID,
    decision,
    ...(message === undefined ? {} : { message }),
  };
}

async function settled(work: Promise<void>): Promise<boolean> {
  return Promise.race([work.then(() => true), Bun.sleep(5).then(() => false)]);
}

describe("the answer to the brake's question", () => {
  test.each([
    ["once", "before"],
    ["once", "after"],
    ["always", "before"],
  ] as const)(
    "%s, reported %s assert resolves, allows the command",
    async (decision, reports) => {
      const { host, input, work, requestID } = await openQuestion();
      host.reports = reports;
      await host.reply(answer(requestID, decision));
      await work;
      expect(input.effect).toBe("allow");
      expect(input.message).toBeUndefined();
      expect(host.clock.held()).toEqual([]);
    },
  );

  test("an assert that resolves without a seen reply refuses after two seconds", async () => {
    const { host, input, work, requestID } = await openQuestion();
    host.reports = "never";
    await host.reply(answer(requestID, "once"));
    expect(await settled(work)).toBe(false);
    await host.clock.fireNext(REPLY_WAIT_MS);
    await work;
    expect(input).toMatchObject({ effect: "deny", message: NOT_APPROVED });
    expect(host.clock.held()).toEqual([]);
    host.send("permission.replied", {
      sessionID: "ses_main",
      requestID,
      reply: "once",
    });
    await host.delivered();
    expect(input.effect).toBe("deny");
  });

  test.each([
    ["a yes to another request", "per_other", "once"],
    ["a no to this one", "per_1", "reject"],
  ])("%s does not count as the yes", async (_name, repliedID, reply) => {
    const { host, input, work, requestID } = await openQuestion();
    host.send("permission.replied", {
      sessionID: "ses_main",
      requestID: repliedID,
      reply,
    });
    await host.delivered();
    host.reports = "never";
    await host.reply(answer(requestID, "once"));
    await host.clock.fireNext(REPLY_WAIT_MS);
    await work;
    expect(input.effect).toBe("deny");
  });

  test("a yes the host reports for a question it then rejects does not count", async () => {
    const { host, input, work, requestID } = await openQuestion();
    host.send("permission.replied", {
      sessionID: "ses_main",
      requestID,
      reply: "once",
    });
    await host.delivered();
    host.reports = "never";
    await host.reply(answer(requestID, "reject"));
    await work;
    expect(input.effect).toBe("deny");
  });

  test.each([
    [undefined, NOT_APPROVED],
    ["use the other key", `${NOT_APPROVED} use the other key`],
  ])(
    "a rejection with the text %p refuses and passes it on",
    async (text, message) => {
      const { host, input, work, requestID } = await openQuestion();
      await host.reply(answer(requestID, "reject", text));
      await work;
      expect(input).toMatchObject({ effect: "deny", message });
      expect(host.clock.held()).toEqual([]);
    },
  );

  test("a rejection text that holds another plugin's prefix stays whole", async () => {
    const { host, input, work, requestID } = await openQuestion();
    const text = "The guard said Message from another plugin: x";
    await host.reply(answer(requestID, "reject", text));
    await work;
    expect(input).toMatchObject({
      effect: "deny",
      message: `${NOT_APPROVED} ${text}`,
    });
  });

  test("a plugin that turns the question into allow does not answer it", async () => {
    const { host, harness } = await asking();
    host.laterPlugin = (evaluation: Input): void => {
      evaluation.effect = "allow";
    };
    const input = keyRequest();
    const work = harness.evaluate(input);
    await host.clock.fireNext(REPLY_WAIT_MS);
    await work;
    expect(input).toMatchObject({ effect: "deny", message: NOT_APPROVED });
  });

  test("a tool input that changed under the question refuses the command", async () => {
    const event = {
      sessionID: "ses_main",
      messageID: "msg_tool",
      id: "call_1",
      input: { command: COMMAND } as unknown,
    };
    const { host, harness } = await asking();
    harness.tool("execute.before", event);
    const input = keyRequest();
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    event.input = { command: `${COMMAND} -d changed` };
    await host.reply(answer(requestID, "once"));
    await work;
    expect(input).toMatchObject({
      effect: "deny",
      message: "Pending action changed during its review",
    });
  });

  test("two questions of one session are answered apart", async () => {
    const { host, harness } = await asking();
    const inputs = [keyRequest(), keyRequest()] as const;
    const works = inputs.map((input) => harness.evaluate(input));
    await host.opened(2);
    await host.reply(answer("per_2", "once"));
    await works[1];
    expect(inputs[1].effect).toBe("allow");
    expect(inputs[0].effect).toBe("deny");
    expect(await settled(works[0] as Promise<void>)).toBe(false);
    await host.reply(answer("per_1", "reject"));
    await works[0];
    expect(inputs[0].effect).toBe("deny");
  });
});

describe("another request that carries the question's ID", () => {
  const COPIES = [
    ["session", { sessionID: "ses_other" }],
    ["action", { action: "read" }],
    ["resources", { resources: ["printf safe"] }],
  ] as const;

  /** Announces the other request before the host creates the question. */
  async function copied(other: object): Promise<{
    host: QuestionHost;
    harness: ServerFixture;
    input: Input;
    work: Promise<void>;
  }> {
    const { host, harness } = await asking();
    let create!: () => void;
    host.beforeCreate = new Promise((resolve) => {
      create = resolve;
    });
    const input = keyRequest();
    const work = harness.evaluate(input);
    await until(() => host.evaluated.length === 1, "the hook");
    const copy = { ...(host.asserted[0] as Asked), id: "per_copy", ...other };
    host.send("permission.asked", copy);
    await host.delivered();
    create();
    await host.opened();
    return { host, harness, input, work };
  }

  test.each(COPIES)(
    "with another %s, a yes to it does not count",
    async (_name, other) => {
      const { host, input, work } = await copied(other);
      host.send("permission.replied", {
        sessionID: "ses_main",
        requestID: "per_copy",
        reply: "once",
      });
      await host.delivered();
      host.reports = "never";
      await host.reply(answer("per_1", "once"));
      await host.clock.fireNext(REPLY_WAIT_MS);
      await work;
      expect(input).toMatchObject({ effect: "deny", message: NOT_APPROVED });
    },
  );

  test.each(COPIES)(
    "with another %s, the real yes counts",
    async (_name, other) => {
      const { host, input, work } = await copied(other);
      await host.reply(answer("per_1", "once"));
      await work;
      expect(input.effect).toBe("allow");
    },
  );

  test("an interrupt closes the real question", async () => {
    const { host, harness, input, work } = await copied(COPIES[0][1]);
    harness.event("ses_main");
    await work;
    expect(input.effect).toBe("deny");
    expect(host.replies).toEqual([answer("per_1", "reject", CLOSED)]);
    expect(host.pending.size).toBe(0);
  });

  test("the host's list does not lead to it either", async () => {
    const { host, harness } = await asking({
      list: async () => [
        { ...host.asserted[0], id: "per_copy", action: "read" },
        ...host.pending.values(),
      ],
    });
    host.announces = false;
    const work = harness.evaluate(keyRequest());
    await host.opened();
    harness.event("ses_main");
    await work;
    await until(() => host.replies.length === 1, "the closing");
    expect(host.replies).toEqual([answer("per_1", "reject", CLOSED)]);
  });
});

describe("raising the brake's question", () => {
  test("it holds the action, the command and no choice to save", async () => {
    const { host, harness, input, work, requestID } = await openQuestion();
    expect(host.asserted).toEqual([
      {
        sessionID: "ses_main",
        agent: "build",
        action: "shell",
        resources: [COMMAND],
        metadata: {
          required: true,
          brakeQuestion: expect.any(String),
          command: COMMAND,
        },
        source: {
          type: "tool",
          messageID: "msg_tool",
          id: String(host.asserted[0]?.metadata.brakeQuestion),
        },
      },
    ]);
    expect(input).toMatchObject({ effect: "deny", message: REASON });
    expect(harness.reviews()).toBe(0);
    await host.reply(answer(requestID, "reject"));
    await work;
  });

  test("an assert that throws refuses the command", async () => {
    const { host, harness } = await asking();
    host.assertError = new Error("host is gone");
    const rejected = keyRequest();
    await harness.evaluate(rejected);
    expect(rejected).toMatchObject({
      effect: "deny",
      message: `${NOT_APPROVED} host is gone`,
    });
    expect(host.asserted).toHaveLength(1);
    const thrown = await asking({
      assert: () => {
        throw new Error("not a promise");
      },
    });
    const input = keyRequest();
    await thrown.harness.evaluate(input);
    expect(input.effect).toBe("deny");
    expect(thrown.host.clock.held()).toEqual([]);
  });

  test("escalationMode deny refuses without a question", async () => {
    const { host, harness } = await asking({
      config: { escalationMode: "deny" },
    });
    const input = keyRequest();
    await harness.evaluate(input);
    expect(input).toMatchObject({ effect: "deny", message: REASON });
    expect(host.asserted).toEqual([]);
  });

  type End = (harness: ServerFixture) => Promise<void> | void;
  const interrupt: End = (harness: ServerFixture) => harness.event("ses_main");
  const loseEvents: End = (harness: ServerFixture) => harness.endEvents();
  const shutDown: End = (harness: ServerFixture) => harness.dispose();
  const nothing: End = () => {};
  test.each([
    ["interrupted", 5000, interrupt],
    ["cut off from the event stream", 5000, loseEvents],
    ["shut down", 5000, shutDown],
    ["out of time", 20, nothing],
  ] as const)(
    "a review that was %s before its result opens no question",
    async (_name, budget, end) => {
      const lookup = held();
      const { host, harness } = await asking({
        budget,
        emit: () => lookup,
      });
      const input = keyRequest();
      const work = harness.evaluate(input);
      await Bun.sleep(budget === 20 ? 40 : 1);
      const ended = end(harness);
      await Bun.sleep(1);
      release();
      await work;
      await ended;
      expect(input.effect).toBe("deny");
      expect(host.asserted).toEqual([]);
    },
  );

  test("the review budget does not end an open question", async () => {
    const { host, input, work, requestID } = await openQuestion({ budget: 60 });
    await Bun.sleep(80);
    expect(await settled(work)).toBe(false);
    await host.reply(answer(requestID, "once"));
    await work;
    expect(input.effect).toBe("allow");
  });

  test("open questions take no review slot", async () => {
    const { host, harness } = await asking();
    const works = Array.from({ length: 32 }, () =>
      harness.evaluate(keyRequest()),
    );
    await host.opened(32);
    expect((await harness.rpc.status()).pending).toBe(0);
    const next = harness.input();
    await harness.evaluate(next);
    expect(next.effect).toBe("allow");
    expect(harness.reviews()).toBe(1);
    harness.event("ses_main");
    await Promise.all(works);
  });

  test("one audit record is written, when the question opens", async () => {
    const { host, harness, work, requestID } = await openQuestion();
    let records: Record<string, unknown>[] = [];
    await until(async () => {
      records = await harness.records().catch(() => []);
      return records.length > 0;
    }, "the audit record");
    expect(records[0]).toMatchObject({
      outcome: "escalate",
      reason: REASON,
      decisionSource: "emergency-brake",
      resolution: "brake-question",
      application: "human-pending",
    });
    await host.reply(answer(requestID, "once"));
    await work;
    await harness.dispose();
    expect(await harness.records()).toHaveLength(1);
  });
});

describe("the plugin's hook on its own question", () => {
  test.each(["ask", "allow"] as const)(
    "a question that arrives as %s stays a question, without a review",
    async (ruled) => {
      const { host, harness } = await asking();
      host.ruled = ruled;
      const input = keyRequest();
      const work = harness.evaluate(input);
      await host.opened();
      expect(host.evaluated).toMatchObject([
        { effect: "ask", message: REASON },
      ]);
      expect(harness.reviews()).toBe(0);
      harness.event("ses_main");
      await work;
    },
  );

  test("a question another plugin has refused stays refused", async () => {
    const { host, harness } = await asking();
    host.ruled = "deny";
    const input = keyRequest();
    await harness.evaluate(input);
    expect(host.evaluated).toMatchObject([{ effect: "deny" }]);
    expect(input.effect).toBe("deny");
  });

  test("it stays a question while the reviewer is overloaded", async () => {
    const { host, harness } = await asking({ delay: held() });
    let raise!: () => void;
    host.beforeHook = new Promise((resolve) => {
      raise = resolve;
    });
    const asked = harness.evaluate(keyRequest("ses_asked"));
    await until(() => host.asserted.length === 1, "the call to assert");
    const reviews = Array.from({ length: 32 }, () =>
      harness.evaluate(harness.input()),
    );
    await harness.started(32);
    raise();
    await host.opened();
    expect(host.evaluated).toMatchObject([{ effect: "ask" }]);
    harness.event("ses_asked");
    release();
    await Promise.all([asked, ...reviews]);
  });

  function question(asked: Asked | undefined, effect: Input["effect"]): Input {
    return { ...(asked as Asked), effect };
  }

  test("a closed question is refused, a made-up one reviewed", async () => {
    const { host, harness, work, requestID } = await openQuestion();
    const other = {
      ...question(host.asserted[0], "ask"),
      resources: ["printf safe"],
      metadata: { ...host.asserted[0]?.metadata, command: "printf safe" },
    };
    await harness.evaluate(other);
    expect(other).toMatchObject({ effect: "deny", message: OTHER_QUESTION });
    expect(harness.reviews()).toBe(0);
    await host.reply(answer(requestID, "once"));
    await work;
    for (const effect of ["ask", "allow"] as const) {
      const late = question(host.asserted[0], effect);
      await harness.evaluate(late);
      expect(late.effect).toBe("deny");
    }
    expect(harness.reviews()).toBe(0);
    const madeUp = harness.input();
    Reflect.set(madeUp, "metadata", {
      ...madeUp.metadata,
      brakeQuestion: "made-up",
    });
    await harness.evaluate(madeUp);
    expect(harness.reviews()).toBe(1);
  });

  test("256 closed questions are remembered, and an open one always", async () => {
    const { host, harness, input, work, requestID } = await openQuestion();
    host.assertError = new Error("refused");
    for (let count = 0; count < 257; count++)
      await harness.evaluate(keyRequest("ses_other"));
    const open = question(host.asserted[0], "allow");
    await harness.evaluate(open);
    expect(open.effect).toBe("ask");
    const kept = question(host.asserted[2], "ask");
    await harness.evaluate(kept);
    expect(kept.effect).toBe("deny");
    expect(harness.reviews()).toBe(0);
    expect(host.asserted).toHaveLength(258);
    const forgotten = question(host.asserted[1], "ask");
    await harness.evaluate(forgotten);
    // Reviewed as a request of its own, which the brake asks about again.
    expect(host.asserted).toHaveLength(259);
    await host.reply(answer(requestID, "once"));
    await work;
    expect(input.effect).toBe("allow");
    // Its age counts from its closing, not from its opening.
    const late = question(host.asserted[0], "allow");
    await harness.evaluate(late);
    expect(late.effect).toBe("deny");
  });
});

describe("closing the brake's question", () => {
  test.each(["session.execution.interrupted", "session.deleted"])(
    "%s rejects the session's question and refuses the command",
    async (type) => {
      const { host, harness, input, work, requestID } = await openQuestion();
      const other = keyRequest("ses_other");
      const otherWork = harness.evaluate(other);
      await host.opened(2);
      host.send(type, {});
      await host.delivered();
      expect(host.replies).toEqual([]);
      host.send(type, { sessionID: "ses_main" });
      await work;
      expect(input).toMatchObject({ effect: "deny", message: CLOSED });
      expect(host.replies).toEqual([answer(requestID, "reject", CLOSED)]);
      expect(await settled(otherWork)).toBe(false);
      host.send(type, { sessionID: "ses_other" });
      await otherWork;
      expect(host.pending.size).toBe(0);
      expect(host.clock.held()).toEqual([]);
    },
  );

  test("the refusal does not wait for the host, and a late yes changes nothing", async () => {
    const never = held();
    const { host, harness, input, work, requestID } = await openQuestion({
      reply: () => never,
    });
    harness.event("ses_main");
    await work;
    expect(input.effect).toBe("deny");
    await host.reply(answer(requestID, "once"));
    await host.delivered();
    expect(input).toMatchObject({ effect: "deny", message: CLOSED });
    expect(host.clock.held()).toEqual([]);
  });

  test("an interrupt right at the end of the review reaches the question", async () => {
    const host = new QuestionHost();
    let ending = false;
    const harness = host.attach(
      await start(
        host.options({
          emit: async () => {
            if (ending) harness.event("ses_main");
            ending = true;
          },
        }),
      ),
    );
    const input = keyRequest();
    await harness.evaluate(input);
    expect(input).toMatchObject({ effect: "deny", message: CLOSED });
    await until(() => {
      host.clock.fire(CLOSING_PAUSE_MS);
      return host.evaluated.length === 1 && host.clock.held().length === 0;
    }, "the closing");
    expect(host.pending.size).toBe(0);
  });

  test("a question that has not reached the hook is refused there", async () => {
    const { host, harness } = await asking();
    let raise!: () => void;
    host.beforeHook = new Promise((resolve) => {
      raise = resolve;
    });
    const input = keyRequest();
    const work = harness.evaluate(input);
    await until(() => host.asserted.length === 1, "the call to assert");
    harness.event("ses_main");
    await work;
    expect(input).toMatchObject({ effect: "deny", message: CLOSED });
    raise();
    await until(() => host.evaluated.length === 1, "the hook");
    expect(host.evaluated).toMatchObject([{ effect: "deny" }]);
    await host.clock.fireNext(CLOSING_PAUSE_MS);
    await Bun.sleep(1);
    expect(host.clock.held()).toEqual([]);
    expect(host.pending.size).toBe(0);
    expect(harness.reviews()).toBe(0);
  });

  test.each([
    ["announced after the last look at the host's list", true],
    ["found in the host's list", false],
  ])(
    "a question the host creates after the closing is rejected when %s",
    async (_name, announces) => {
      const errors = quietErrors();
      const { host, harness } = await asking();
      host.announces = announces;
      let create!: () => void;
      host.beforeCreate = new Promise((resolve) => {
        create = resolve;
      });
      const input = keyRequest();
      const work = harness.evaluate(input);
      await until(() => host.evaluated.length === 1, "the hook");
      harness.event("ses_main");
      await work;
      expect(input.effect).toBe("deny");
      if (announces)
        await until(() => {
          host.clock.fire();
          return errors.mock.calls.length > 0;
        }, "the last look");
      create();
      if (!announces) {
        await until(() => host.pending.size === 1, "the question");
        await host.clock.fireNext(CLOSING_PAUSE_MS);
      }
      await until(() => host.replies.length === 1, "the closing");
      expect(host.replies[0]).toEqual(answer("per_1", "reject", CLOSED));
      expect(host.pending.size).toBe(0);
      expect(host.clock.held()).toEqual([]);
    },
  );

  test("a question that cannot be closed is logged", async () => {
    const errors = quietErrors();
    const { host, harness, work } = await openQuestion({
      reply: async () => {
        throw new Error("host is busy");
      },
    });
    harness.event("ses_main");
    await work;
    await until(() => {
      host.clock.fire();
      return errors.mock.calls.length > 0;
    }, "the log line");
    expect(errors).toHaveBeenCalledWith(
      "[opencode-permission-reviewer] An emergency brake question could not be closed",
      "Error: host is busy",
    );
    expect(host.clock.held()).toEqual([]);
  });

  test("the end of the event stream closes every question", async () => {
    quietErrors();
    const { host, harness } = await asking();
    host.announces = false;
    const inputs = [keyRequest(), keyRequest("ses_other")];
    const works = inputs.map((input) => harness.evaluate(input));
    await host.opened(2);
    harness.endEvents();
    await Promise.all(works);
    expect(inputs.map(({ effect }) => effect)).toEqual(["deny", "deny"]);
    await until(() => host.pending.size === 0, "the closing");
    expect(host.replies.map(({ decision }) => decision)).toEqual([
      "reject",
      "reject",
    ]);
  });

  test("shutdown closes every question and waits for the commands to be refused", async () => {
    const { host, harness, input, work, requestID } = await openQuestion();
    let returned = false;
    void work.then(() => {
      returned = true;
    });
    await harness.dispose();
    expect(returned).toBe(true);
    expect(input).toMatchObject({ effect: "deny", message: CLOSED });
    expect(host.replies).toEqual([answer(requestID, "reject", CLOSED)]);
    expect(host.pending.size).toBe(0);
    expect(host.clock.held()).toEqual([]);
    const late: Input = { ...(host.asserted[0] as Asked), effect: "allow" };
    await harness.evaluate(late);
    expect(late.effect).toBe("deny");
    expect(harness.reviews()).toBe(0);
  });

  /** Closes a question the host has not created yet, and fires every pause up
   *  to `count`. Returns the pauses and what lets the host create it. */
  async function closedBeforeCreation(count: number): Promise<{
    host: QuestionHost;
    harness: ServerFixture;
    pauses: number[];
    create: () => void;
  }> {
    const { host, harness } = await asking();
    host.announces = false;
    let create!: () => void;
    host.beforeCreate = new Promise((resolve) => {
      create = resolve;
    });
    const work = harness.evaluate(keyRequest());
    await until(() => host.evaluated.length === 1, "the hook");
    harness.event("ses_main");
    await work;
    const pauses: number[] = [];
    while (pauses.length < count) {
      await until(() => host.clock.held().length === 1, "the next pause");
      pauses.push(...host.clock.held());
      host.clock.fire();
    }
    return { host, harness, pauses, create };
  }

  test("a late question is looked for about 30 seconds, less and less often", async () => {
    const { host, pauses, create } = await closedBeforeCreation(9);
    expect(pauses).toEqual([...pauses].sort((a, b) => a - b));
    await until(() => host.clock.held().length === 1, "the last pause");
    const total = [...pauses, ...host.clock.held()].reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(25_000);
    expect(total).toBeLessThanOrEqual(35_000);
    create();
    await until(() => host.pending.size === 1, "the question");
    host.clock.fire();
    await until(() => host.pending.size === 0, "the closing");
    expect(host.clock.held()).toEqual([]);
  });

  test("shutdown cuts a long pause short with one last look", async () => {
    const errors = quietErrors();
    const { host, harness } = await closedBeforeCreation(6);
    await until(() => host.clock.held().length === 1, "a long pause");
    const started = Date.now();
    await harness.dispose();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(host.clock.held()).toEqual([]);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  test("30 minutes without an answer close it", async () => {
    const { host, input, work, requestID } = await openQuestion();
    expect(BRAKE_QUESTION_MS).toBe(1_800_000);
    expect(host.clock.held()).toEqual([BRAKE_QUESTION_MS]);
    host.clock.fire(BRAKE_QUESTION_MS);
    await work;
    expect(input).toMatchObject({ effect: "deny", message: UNANSWERED });
    expect(host.replies).toEqual([answer(requestID, "reject", UNANSWERED)]);
    expect(host.clock.held()).toEqual([]);
  });
});
