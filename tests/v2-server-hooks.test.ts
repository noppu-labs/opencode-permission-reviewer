import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { V2_REVIEWER_BASE } from "../src/kernel/reviewer-locations.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import { expandHome } from "../src/utils/expand-home.ts";
import { holdOneSecondTimers, holdTimers } from "./held-timers.ts";
import { until } from "./poll-until.ts";
import {
  type Input,
  lifecycle,
  pendingReview,
  type ServerFixture,
} from "./v2-server-fixture.ts";
import {
  assistant,
  compactedAt,
  event as hostEvent,
  user,
} from "./v2-user-message-log-fixture.ts";

const { start, held, release, quietErrors } = lifecycle();

function toolEvent(id: string): {
  sessionID: string;
  messageID: string;
  id: string;
  input: unknown;
} {
  return {
    sessionID: "ses_main",
    messageID: "msg_tool",
    id,
    input: { filePath: "notes.txt" },
  };
}

function edit(harness: ServerFixture, id: string): Input {
  return {
    ...harness.input(),
    action: "edit",
    resources: ["notes.txt"],
    metadata: {},
    source: { type: "tool", messageID: "msg_tool", id },
  };
}

function sendUserMessage(
  harness: ServerFixture,
  id: string,
  text: string,
  created: number,
  directory = harness.directory,
): void {
  harness.send(
    hostEvent(
      "session.inbox.enqueued",
      created,
      {
        sessionID: "ses_main",
        inboxID: id,
        item: { type: "user", payload: { text } },
      },
      directory,
    ),
  );
  harness.send(
    hostEvent(
      "session.inbox.delivered",
      created,
      { sessionID: "ses_main", inboxID: id },
      directory,
    ),
  );
}

async function outcomeOf(harness: ServerFixture, id: string): Promise<Input> {
  const input = edit(harness, id);
  await harness.evaluate(input);
  return input;
}

const incomplete = {
  effect: "ask" as const,
  message:
    "Automatic approval is blocked: a material part of the pending action was elided, truncated or hidden by secret redaction in the reviewer evidence, so the model judged an incomplete view of the action.",
};

test("v2 reviews read the exact tool input retained by the tool hooks", async () => {
  const harness = await start();
  harness.tool("execute.before", toolEvent("call_kept"));
  expect((await outcomeOf(harness, "call_kept")).effect).toBe("allow");
  expect(await outcomeOf(harness, "call_unknown")).toMatchObject(incomplete);
  harness.tool("execute.after", toolEvent("call_kept"));
  expect(await outcomeOf(harness, "call_kept")).toMatchObject(incomplete);
  Array.from({ length: 513 }, (_, index) =>
    harness.tool("execute.before", toolEvent(`call_${index}`)),
  );
  expect(await outcomeOf(harness, "call_0")).toMatchObject(incomplete);
  expect((await outcomeOf(harness, "call_512")).effect).toBe("allow");
});

test("a review after a compaction sees the earlier user message", async () => {
  const messages: unknown[] = [user("m1", "Push the branch", 10)];
  let inspected: ReviewEnvelope | undefined;
  const harness = await start({
    context: messages,
    inspect: (evidence: ReviewEnvelope) => {
      inspected = evidence;
    },
  });
  harness.send(
    hostEvent(
      "session.inbox.enqueued",
      10,
      {
        sessionID: "ses_main",
        inboxID: "m1",
        item: { type: "user", payload: { text: "Push the branch" } },
      },
      harness.directory,
    ),
  );
  harness.send(
    hostEvent(
      "session.inbox.delivered",
      10,
      { sessionID: "ses_main", inboxID: "m1" },
      harness.directory,
    ),
  );
  await until(() => harness.queuedEvents() === 0, "the user message events");
  await harness.compaction({ sessionID: "ses_main" });
  harness.send(
    hostEvent(
      "session.compaction.started",
      20,
      { sessionID: "ses_main", reason: "auto" },
      harness.directory,
    ),
  );
  harness.send(
    hostEvent(
      "session.compaction.ended",
      30,
      { sessionID: "ses_main", reason: "auto", text: "summary" },
      harness.directory,
    ),
  );
  await until(() => harness.queuedEvents() === 0, "the compaction event");
  messages.splice(0, messages.length, compactedAt(20), user("m2", "go on", 40));
  const input = harness.input();
  await harness.evaluate(input);
  expect(input.effect).toBe("allow");
  expect(
    inspected?.intent?.directUserIntent.map((block) => block.text),
  ).toEqual(["Push the branch", "go on"]);
});

test("events feed the user message log between compactions", async () => {
  const messages: unknown[] = [
    user("m1", "Push the branch", 10),
    assistant(15),
  ];
  let inspected: ReviewEnvelope | undefined;
  const harness = await start({
    context: messages,
    inspect: (evidence: ReviewEnvelope) => {
      inspected = evidence;
    },
  });
  sendUserMessage(harness, "m1", "Push the branch", 10);
  await until(() => harness.queuedEvents() === 0, "the first user message");
  await harness.compaction({ sessionID: "ses_main" });
  sendUserMessage(harness, "m2", "Do not push to main", 20);
  await until(() => harness.queuedEvents() === 0, "the second user message");
  harness.send(
    hostEvent(
      "session.compaction.started",
      25,
      { sessionID: "ses_main", reason: "auto" },
      harness.directory,
    ),
  );
  harness.send(
    hostEvent(
      "session.compaction.ended",
      30,
      { sessionID: "ses_main", reason: "auto", text: "summary" },
      harness.directory,
    ),
  );
  await until(() => harness.queuedEvents() === 0, "the compaction event");
  messages.splice(0, messages.length, compactedAt(25), user("m3", "go on", 40));
  sendUserMessage(harness, "m3", "go on", 40);
  await until(() => harness.queuedEvents() === 0, "the third user message");
  const input = harness.input();
  await harness.evaluate(input);
  expect(input.effect).toBe("allow");
  expect(
    inspected?.intent?.directUserIntent.map((block) => block.text),
  ).toEqual(["Push the branch", "Do not push to main", "go on"]);
});

test("an event from another directory does not enter the user message log", async () => {
  const messages: unknown[] = [user("m1", "go on", 20)];
  let inspected: ReviewEnvelope | undefined;
  const harness = await start({
    context: messages,
    inspect: (evidence: ReviewEnvelope) => {
      inspected = evidence;
    },
  });
  sendUserMessage(
    harness,
    "other",
    "Do not push to main",
    10,
    "/another-location",
  );
  await until(
    () => harness.queuedEvents() === 0,
    "the other directory's event",
  );
  await harness.evaluate(harness.input());
  expect(
    inspected?.intent?.directUserIntent.map((block) => block.text),
  ).toEqual(["go on"]);
});

async function expectNoUserMessageLog(harness: ServerFixture): Promise<void> {
  sendUserMessage(harness, "m1", "Push the branch", 10);
  await until(() => harness.queuedEvents() === 0, "the user message events");
  await harness.evaluate(harness.input());
  expect(harness.storedKeys()).toEqual([]);
  await harness.dispose();
  // The status RPC, two tool hooks and the permission hook.
  expect(harness.registrationDisposals()).toBe(4);
}

test("a user message is stored in an ordinary location", async () => {
  const harness = await start();
  sendUserMessage(harness, "m1", "Push the branch", 10);
  await harness.evaluate(harness.input());
  expect(harness.storedKeys()).toContain("user-message/ses_main/m1");
});

test("no user message log is kept in a reviewer location", async () => {
  await expectNoUserMessageLog(
    await start({
      location: join(
        expandHome(V2_REVIEWER_BASE),
        "opencode-reviewer-1-abcdef",
      ),
    }),
  );
});

test("no user message log is kept with an explicit host URL", async () => {
  const name = "OPENCODE_PERMISSION_REVIEWER_HOST_URL";
  const previous = process.env[name];
  process.env[name] = "http://127.0.0.1:1";
  try {
    await expectNoUserMessageLog(await start());
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
});

test("the compaction hook leaves the event untouched and survives a failing context read", async () => {
  const errors = quietErrors();
  const harness = await start({
    hookContextError: new Error("context read failed"),
  });
  const event = { sessionID: "ses_main" };
  await harness.compaction(event);
  expect(event).toEqual({ sessionID: "ses_main" });
  expect(errors).toHaveBeenCalledWith(
    "[opencode-permission-reviewer] Could not sync the user message log on compaction",
    "Error: context read failed",
  );
});

test("shutdown disposes the compaction hook", async () => {
  const harness = await start();
  await harness.dispose();
  expect(harness.registrationDisposals()).toBe(5);
});

test("a compaction hook with a hanging storage returns after its time limit", async () => {
  const errors = quietErrors();
  const harness = await start({ hangStorage: true });
  const timers = holdTimers(2000);
  try {
    const work = harness.compaction({ sessionID: "ses_main" });
    await until(() => timers.pending === 1, "the compaction sync time limit");
    timers.fire();
    await work;
  } finally {
    timers.restore();
  }
  expect(errors).toHaveBeenCalledWith(
    "[opencode-permission-reviewer] Could not sync the user message log on compaction",
    "Error: Reviewer timed out after 2000ms",
  );
});

test("v2 reviews deny when the retained tool input is replaced during the review", async () => {
  const harness = await start({ delay: held() });
  const event = toolEvent("call_replaced");
  harness.tool("execute.before", event);
  const input = edit(harness, "call_replaced");
  const work = harness.evaluate(input);
  await harness.started(1);
  event.input = { filePath: "other.txt" };
  release();
  await work;
  expect(input.effect).toBe("deny");
  expect(input.message).toBe("Pending action changed during its review");
});

test.each([
  { type: "session.deleted", data: { sessionID: "ses_main" } },
  { type: "session.execution.interrupted", data: { sessionID: "ses_main" } },
])(
  "v2 host events: $type without a location cancels the session's review and other events are ignored",
  async (cancel) => {
    const harness = await start({ delay: held() });
    const { input, work } = await pendingReview(harness);
    const located = { location: { directory: harness.directory } };
    harness.send({
      type: "session.updated",
      data: { sessionID: "ses_main" },
      ...located,
    });
    harness.send({ type: "session.deleted", ...located });
    harness.send({
      type: "session.deleted",
      data: { sessionID: "ses_other" },
      ...located,
    });
    await until(
      () => harness.queuedEvents() === 0,
      "the server to take every host event",
    );
    expect(input.effect).toBe("ask");
    harness.send(cancel);
    await work;
    expect(input.effect).toBe("deny");
    expect(input.message).toBe(
      "Review was cancelled or its total deadline expired",
    );
  },
);

test("v2 host event failures are logged and later reviews are denied with the reason", async () => {
  const errors = quietErrors();
  const harness = await start();
  harness.failEvents(new Error("stream reset"));
  await until(
    () => errors.mock.calls.length > 0,
    "the subscription failure log",
  );
  expect(errors).toHaveBeenCalledWith(
    "[opencode-permission-reviewer] Host event subscription failed",
    "Error: stream reset",
  );
  expect(await harness.rpc.status()).toMatchObject({
    eventConnection: "unavailable",
  });
  const input = harness.input();
  await harness.evaluate(input);
  expect(input.effect).toBe("deny");
  expect(input.message).toBe("Reviewer host event connection is unavailable");
  await harness.dispose();
  const after = harness.input();
  await harness.evaluate(after);
  expect(after.message).toBe("Reviewer is shutting down");
  expect(harness.reviews()).toBe(0);
});

test.each([false, true])(
  "v2 UI publication failures are logged only when debug is %p",
  async (debug) => {
    const errors = quietErrors();
    const phases: string[] = [];
    const harness = await start({
      config: { debug },
      emit: async (_name: string, payload: unknown): Promise<void> => {
        phases.push((payload as { status: { phase: string } }).status.phase);
        throw new Error("UI gone");
      },
    });
    const input = harness.input();
    await harness.evaluate(input);
    expect(input.effect).toBe("allow");
    await until(
      () => phases.includes("approved"),
      "the final UI status publication",
    );
    const logged = errors.mock.calls.some(
      ([message]) =>
        message ===
        "[opencode-permission-reviewer] UI event publication failed",
    );
    expect(logged).toBe(debug);
  },
);

test("v2 shutdown logs a failed backend cleanup", async () => {
  const errors = quietErrors();
  const harness = await start({
    backendDispose: async (): Promise<void> => {
      throw new Error("cleanup failed");
    },
  });
  await harness.dispose();
  expect(errors).toHaveBeenCalledWith(
    "[opencode-permission-reviewer] Reviewer shutdown cleanup timed out",
    "Error: cleanup failed",
  );
});

async function evaluateBatch(
  harness: ServerFixture,
  batch: number,
): Promise<void> {
  await Promise.all(
    Array.from({ length: 32 }, (_, index) =>
      harness.evaluate(harness.input(`ses_${batch}_${index}`)),
    ),
  );
}

test("v2 UI statuses stay bounded and notifications past capacity are omitted", async () => {
  const errors = quietErrors();
  const harness = await start({
    emit: (_name: string, payload: unknown): Promise<void> =>
      (payload as { status: { phase: string } }).status.phase === "reviewing"
        ? Promise.resolve()
        : new Promise<void>(() => {}),
  });
  // UI publications are bounded by 1 s; holding that bound keeps them pending
  // however slow the runner is, so the notification queue still fills.
  const timers = holdOneSecondTimers();
  try {
    await Array.from({ length: 9 }).reduce<Promise<void>>(
      (previous, _, batch) =>
        previous.then(() => evaluateBatch(harness, batch)),
      Promise.resolve(),
    );
  } finally {
    try {
      timers.fire();
    } finally {
      timers.restore();
    }
  }
  const reviews = (await harness.rpc.snapshot()).reviews as Array<{
    sessionID: string;
    phase: string;
  }>;
  expect(reviews).toHaveLength(256);
  expect(reviews.some((review) => review.sessionID === "ses_0_0")).toBe(false);
  expect(reviews.at(-1)?.phase).toBe("reviewing");
  expect(errors).toHaveBeenCalledWith(
    "[opencode-permission-reviewer] Review notification capacity exhausted; notification omitted",
    "",
  );
});

describe("host hardening batch 13", () => {
  test.each([
    { id: "form_a", sessionID: "ses_main", title: "Scope", fields: [] },
    { id: "form_b", sessionID: 7, title: "Scope", fields: [{ key: "one" }] },
    { id: "form_c", sessionID: "ses_main", title: "Scope", fields: [null] },
  ])("reviews the next ask: %p", async (form) => {
    const errors = quietErrors();
    const harness = await start({ config: { askDecisions: true } });
    harness.send({
      type: "form.created",
      data: { form },
      location: { directory: harness.directory },
    });
    await until(
      () => harness.queuedEvents() === 0,
      "the server to take every host event",
    );
    expect(await harness.rpc.status()).toMatchObject({
      eventConnection: "connected",
    });
    const input = harness.input();
    await harness.evaluate(input);
    expect(input.effect).toBe("allow");
    expect(errors).not.toHaveBeenCalled();
  });
});
