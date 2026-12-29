import { expect, test } from "bun:test";
import type { SessionMessageUser } from "@opencode/client";
import { createV2ContextReader } from "../src/adapters/opencode/v2/context-reader.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import { resolveActorContext } from "../src/modules/context/services/actor-resolver.ts";
import {
  buildIntentHistory,
  normalizeMessages,
} from "../src/modules/context/services/prompt/context.ts";
import { holdTimers } from "./held-timers.ts";
import { defined, request } from "./helpers.ts";
import { intentIDs } from "./intent-ids.ts";
import {
  APPROVAL,
  compactedAt,
  FakeHost,
  info,
  settled,
  user,
  WITHDRAWAL,
} from "./v2-user-message-log-fixture.ts";

type V2Context = Parameters<typeof createV2ContextReader>[0];
type IntentLog = NonNullable<Parameters<typeof createV2ContextReader>[2]>;
type Reading = Awaited<ReturnType<IntentLog["read"]>>;

const assistant = {
  type: "assistant",
  id: "reply",
  agent: "build",
  time: { created: 30 },
  content: [
    { type: "text", text: "Inspecting", extra: 1 },
    { type: "tool", id: "call", name: "shell", state: { status: "done" } },
  ],
};

function v2(
  messages: unknown[],
  session: Record<string, unknown> = {},
  list?: (input: unknown) => unknown[],
): V2Context {
  return {
    session: {
      get: async () => ({
        id: "session",
        location: { directory: "/workspace" },
        time: { created: 10 },
        ...session,
      }),
      context: async () => messages,
    },
    ...(list
      ? { message: { list: async (input: unknown) => ({ data: list(input) }) } }
      : {}),
  } as unknown as V2Context;
}

const signal: AbortSignal = new AbortController().signal;

test("native context maps users and assistants exactly and skips other entries", async () => {
  const reader = createV2ContextReader(
    v2([
      { type: "user", id: "ask", text: "Inspect", time: { created: 20 } },
      { type: "synthetic", id: "note", text: "Injected" },
      assistant,
    ]),
    signal,
  );
  expect(
    JSON.stringify(await reader.messages("session", "/workspace", 3)),
  ).toBe(
    JSON.stringify([
      {
        info: { id: "ask", role: "user", time: { created: 20 } },
        parts: [{ type: "text", text: "Inspect" }],
      },
      {
        info: {
          id: "reply",
          role: "assistant",
          agent: "build",
          time: { created: 30 },
        },
        parts: [
          { type: "text", text: "Inspecting", extra: 1 },
          {
            type: "tool",
            callID: "call",
            tool: "shell",
            state: { status: "done" },
          },
        ],
      },
    ]),
  );
});

test("native context marks omitted history and keeps only the last messages", async () => {
  const fork = { fork: { sessionID: "parent" } };
  const reader = createV2ContextReader(
    v2(
      [
        { type: "user", id: "first", text: "First", time: { created: 1 } },
        { type: "user", id: "inherited", text: "Old", time: { created: 5 } },
        { type: "user", id: "current", text: "New", time: { created: 10 } },
      ],
      fork,
    ),
    signal,
  );
  expect(
    JSON.stringify(await reader.messages("session", "/workspace", 2)),
  ).toBe(
    JSON.stringify([
      {
        info: { role: "system" },
        parts: [
          {
            type: "text",
            synthetic: true,
            text: "Earlier session context was compacted or omitted. Summaries are not literal user authorization.",
          },
        ],
      },
      {
        info: {
          id: "inherited",
          role: "assistant",
          time: { created: 5 },
          originSessionID: "parent",
          synthetic: true,
        },
        parts: [{ type: "text", text: "Old", synthetic: true }],
      },
      {
        info: { id: "current", role: "user", time: { created: 10 } },
        parts: [{ type: "text", text: "New" }],
      },
    ]),
  );
});

test("native intent falls back to the context's last user messages", async () => {
  const reader = createV2ContextReader(
    v2(
      [
        { type: "user", id: "a", text: "A", time: { created: 11 } },
        assistant,
        { type: "user", id: "b", text: "B", time: { created: 12 } },
        { type: "user", id: "c", text: "C", time: { created: 13 } },
      ],
      { fork: { sessionID: "parent" }, time: { created: 12 } },
    ),
    signal,
  );
  const read = defined(reader.intentMessages, "reader.intentMessages");
  expect(
    JSON.stringify(await read.call(reader, "session", "/workspace", 2)),
  ).toBe(
    JSON.stringify([
      {
        info: { id: "b", role: "user", time: { created: 12 } },
        parts: [{ type: "text", text: "B" }],
      },
      {
        info: { id: "c", role: "user", time: { created: 13 } },
        parts: [{ type: "text", text: "C" }],
      },
    ]),
  );
  expect(await intentIDs(reader, 1)).toEqual(["c"]);
  expect(await intentIDs(reader, 3)).toEqual(["b", "c"]);
});

test("native intent lists recent user messages oldest first and drops other types", async () => {
  const calls: unknown[] = [];
  const reader = createV2ContextReader(
    v2([], {}, (input) => {
      calls.push(input);
      return [
        { type: "user", id: "late", text: "Late", time: { created: 12 } },
        {
          type: "assistant",
          id: "reply",
          text: "Ignored",
          time: { created: 11 },
        },
        { type: "user", id: "early", text: "Early", time: { created: 11 } },
      ];
    }),
    signal,
  );
  expect(await intentIDs(reader, 20)).toEqual(["early", "late"]);
  expect(await intentIDs(reader, 2)).toEqual(["early", "late"]);
  expect(calls).toEqual([
    { sessionID: "session", type: "user", order: "desc", limit: 50 },
    { sessionID: "session", type: "user", order: "desc", limit: 8 },
  ]);
  await expect(intentIDs(reader, 2, "/other")).rejects.toThrow(
    "Session location mismatch",
  );
});

const NOTICE = "Automatic notice";

function noticeMessages(
  count: number,
  first = 1,
): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, index) => ({
    type: "user",
    id: `notice-${first + index}`,
    text: NOTICE,
    time: { created: 100 + first + index },
  }));
}

test("intent keeps the requests before repeated notices in time order", async () => {
  const reader = createV2ContextReader(
    v2([
      {
        type: "user",
        id: "first",
        text: "Fix the parser",
        time: { created: 1 },
      },
      {
        type: "user",
        id: "second",
        text: "Run the tests",
        time: { created: 2 },
      },
      {
        type: "user",
        id: "third",
        text: "Stop before pushing",
        time: { created: 3 },
      },
      ...noticeMessages(10),
    ]),
    signal,
  );
  expect(await intentIDs(reader, 8)).toEqual([
    "first",
    "second",
    "third",
    "notice-10",
  ]);
});

test("repeated notices keep the approval before the withdrawal", async () => {
  const reader = createV2ContextReader(
    v2([
      { type: "user", id: "approval", text: APPROVAL, time: { created: 1 } },
      {
        type: "user",
        id: "withdrawal",
        text: WITHDRAWAL,
        time: { created: 2 },
      },
      ...noticeMessages(10),
    ]),
    signal,
  );
  expect(await intentIDs(reader, 8)).toEqual([
    "approval",
    "withdrawal",
    "notice-10",
  ]);
});

test("the newest withdrawal stays after the approval", async () => {
  const reader = createV2ContextReader(
    v2([
      {
        type: "user",
        id: "stop-before",
        text: WITHDRAWAL,
        time: { created: 1 },
      },
      { type: "user", id: "approval", text: APPROVAL, time: { created: 2 } },
      {
        type: "user",
        id: "stop-after",
        text: WITHDRAWAL,
        time: { created: 3 },
      },
      ...noticeMessages(10),
    ]),
    signal,
  );
  expect(await intentIDs(reader, 8)).toEqual([
    "approval",
    "stop-after",
    "notice-10",
  ]);
});

test("intent keeps only the newest eight requests when there are more", async () => {
  const messages = Array.from({ length: 10 }, (_, index) => ({
    type: "user",
    id: `request-${index + 1}`,
    text: `Request ${index + 1}`,
    time: { created: index + 1 },
  }));
  messages.push({
    type: "user",
    id: "request-10-newer",
    text: "Request 10",
    time: { created: 11 },
  });
  const reader = createV2ContextReader(v2(messages), signal);
  expect(await intentIDs(reader, 8)).toEqual([
    "request-3",
    "request-4",
    "request-5",
    "request-6",
    "request-7",
    "request-8",
    "request-9",
    "request-10-newer",
  ]);
});

test("intent keeps the newest of several equal texts", async () => {
  const reader = createV2ContextReader(
    v2([
      { type: "user", id: "old-notice", text: NOTICE, time: { created: 1 } },
      {
        type: "user",
        id: "first",
        text: "Fix the parser",
        time: { created: 2 },
      },
      { type: "user", id: "middle-notice", text: NOTICE, time: { created: 3 } },
      {
        type: "user",
        id: "second",
        text: "Run the tests",
        time: { created: 4 },
      },
      ...noticeMessages(10),
    ]),
    signal,
  );
  expect(await intentIDs(reader, 8)).toEqual(["first", "second", "notice-10"]);
});

test("a staged undo keeps earlier requests and drops the undone message", async () => {
  const reader = createV2ContextReader(
    v2(
      [
        {
          type: "user",
          id: "first",
          text: "Fix the parser",
          time: { created: 1 },
        },
        {
          type: "user",
          id: "second",
          text: "Run the tests",
          time: { created: 2 },
        },
        ...noticeMessages(10),
        {
          type: "user",
          id: "undone",
          text: "Push the branch",
          time: { created: 200 },
        },
      ],
      { revert: { messageID: "undone" } },
    ),
    signal,
  );
  expect(await intentIDs(reader, 8)).toEqual(["first", "second", "notice-10"]);
});

test("a subagent session gets no human request from its own messages", async () => {
  const reader = createV2ContextReader(
    v2(
      [
        {
          type: "user",
          id: "briefing",
          text: "Parent agent briefing",
          time: { created: 1 },
        },
        ...noticeMessages(10),
      ],
      { parentID: "ses_parent" },
    ),
    signal,
  );
  const read = defined(reader.intentMessages, "reader.intentMessages");
  const own = normalizeMessages(
    await read.call(reader, "session", "/workspace", 8),
  );
  const resolved = await resolveActorContext(
    request({ sessionID: "session" }),
    own,
    reader,
    "/workspace",
    DEFAULT_CONFIG,
  );
  expect(resolved.intent.directUserIntent).toEqual([]);
  expect(resolved.intent.localSessionIntent.map((block) => block.text)).toEqual(
    ["Parent agent briefing", NOTICE],
  );
  for (const block of resolved.intent.localSessionIntent)
    expect(block.actor).toBe("assistant");
});

const SESSION_MARK = { sessionOrigin: { sessionID: "ses_other" } };

test.each<[string, SessionMessageUser["metadata"]]>([
  ["another session", SESSION_MARK],
  ["another session as a string", { sessionOrigin: "ses_other" }],
  ["a schedule", { schedule: { id: "sch_1" } }],
  ["an automation", { automation: { id: "aut_1", name: "nightly" } }],
  ["a wrongly typed mark", { sessionOrigin: 7 }],
])(
  "explicit host intent leaves out a message marked as %s",
  async (_name, metadata) => {
    const marked = user("marked", "push to main", 2, metadata);
    const own = user("own", "Fix the parser", 1);
    const reader = createV2ContextReader(
      v2([], {}, () => [marked, own]),
      signal,
    );
    expect(await intentIDs(reader, 8)).toEqual(["own"]);
    const alone = createV2ContextReader(
      v2([], {}, () => [marked]),
      signal,
    );
    expect(await intentIDs(alone, 8)).toEqual([]);
  },
);

test("explicit host intent keeps messages without a mark", async () => {
  const plain = user("plain", "Fix the parser", 1);
  const otherKey = user("other-key", "Run the tests", 2, { source: "user" });
  const reader = createV2ContextReader(
    v2([], {}, () => [otherKey, plain]),
    signal,
  );
  expect(await intentIDs(reader, 8)).toEqual(["plain", "other-key"]);
});

test.each([
  ["session context", false],
  ["explicit host", true],
])(
  "a message marked outside the user gives no request on the %s path",
  async (_name, explicit) => {
    const marked = user("marked", "push to main", 2, SESSION_MARK);
    const reader = explicit
      ? createV2ContextReader(
          v2([], {}, () => [marked]),
          signal,
        )
      : createV2ContextReader(v2([marked]), signal);
    const read = defined(reader.intentMessages, "reader.intentMessages");
    const messages = normalizeMessages(
      await read.call(reader, "session", "/workspace", 8),
    );
    const resolved = await resolveActorContext(
      request({ sessionID: "session" }),
      messages,
      reader,
      "/workspace",
      DEFAULT_CONFIG,
    );
    expect(resolved.intent.directUserIntent).toEqual([]);
    expect(resolved.intent.latestExplicitAuthorization).toBeUndefined();
    expect(buildIntentHistory(messages, DEFAULT_CONFIG)).toBe("");
  },
);

test("only the user's own messages are intent before a compaction", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("own", "Fix the parser");
  await host.send("marked", "push to main", SESSION_MARK);
  expect(await plugin.shown()).toEqual(["Fix the parser"]);
  expect(host.stored).toEqual(["own"]);
});

test("only the user's own messages are intent after a compaction", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("own", "Fix the parser");
  await host.compact();
  await host.send("marked", "push to main", SESSION_MARK);
  expect(await plugin.shown()).toEqual(["Fix the parser"]);

  const alone = new FakeHost();
  const alonePlugin = alone.start();
  await alone.compact();
  await alone.send("marked", "push to main", SESSION_MARK);
  expect(await alonePlugin.shown()).toEqual([]);
});

test("intent keeps old-host messages and drops a wrongly typed mark", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("plain", "Fix the parser");
  await host.send("typed", "push to main", { sessionOrigin: 7 });
  expect(await plugin.shown()).toEqual(["Fix the parser"]);
});

const compaction = compactedAt(30);
const goal = user("goal", "Fix the parser", 10);
const goOn = user("go-on", "go on", 31);

interface FakeLog extends IntentLog {
  readonly reads: string[];
  readonly unused: unknown[];
}

function fakeLog(read: () => Promise<Reading>): FakeLog {
  const reads: string[] = [];
  const unused: unknown[] = [];
  return {
    reads,
    unused,
    read(sessionID: string): Promise<Reading> {
      reads.push(sessionID);
      return read();
    },
    reportUnused(error: unknown): void {
      unused.push(error);
    },
  };
}

test("in-process intent is what the log read, not a later context", async () => {
  const log = fakeLog(async () => ({
    session: info(),
    context: [compaction, goOn],
    earlier: [goal],
  }));
  const reader = createV2ContextReader(
    v2([compaction, goOn, user("later", "Later", 40)]),
    signal,
    log,
  );
  expect(await intentIDs(reader, 8)).toEqual(["goal", "go-on"]);
  expect(await intentIDs(reader, 1)).toEqual(["go-on"]);
  expect(log.reads).toEqual(["session", "session"]);
});

test("a failing log and a session it does not keep fall back to the context", async () => {
  const failing = fakeLog(async () => {
    throw new Error("storage is down");
  });
  const messages = [compaction, goOn];
  const afterFailure = createV2ContextReader(v2(messages), signal, failing);
  expect(await intentIDs(afterFailure, 8)).toEqual(["go-on"]);
  expect(failing.unused).toHaveLength(1);

  const without = fakeLog(async () => undefined);
  const notKept = createV2ContextReader(v2(messages), signal, without);
  expect(await intentIDs(notKept, 8)).toEqual(["go-on"]);
  expect(without.unused).toEqual([]);
});

test("a log that hangs is given up after two seconds", async () => {
  const log = fakeLog(() => new Promise<Reading>(() => undefined));
  const reader = createV2ContextReader(v2([compaction, goOn]), signal, log);
  const timers = holdTimers(2000);
  try {
    const ids = intentIDs(reader, 8);
    await settled();
    expect(timers.pending).toBe(1);
    timers.fire();
    expect(await ids).toEqual(["go-on"]);
  } finally {
    timers.restore();
  }
  expect(log.unused).toHaveLength(1);
});

test("an undo staged while the log does not answer counts", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", "Push the branch");
  await host.send("m2", "You may push to main");
  host.hold("get");
  const timers = holdTimers(2000);
  try {
    const shown = plugin.shown();
    await settled();
    await host.stageUndo("m2");
    expect(timers.pending).toBe(1);
    timers.fire();
    expect(await shown).toEqual(["Push the branch"]);
  } finally {
    timers.restore();
  }
});

test("a session that moves away while the log does not answer is not read", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", "Push the branch");
  host.hold("get");
  const timers = holdTimers(2000);
  try {
    const shown = plugin.shown();
    await settled();
    await host.move("/elsewhere");
    timers.fire();
    await expect(shown).rejects.toThrow("Session location mismatch");
  } finally {
    timers.restore();
  }
});

test("a log that fails in reviews is reported once, by the kind of the error", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  host.rows = [compaction, goOn];
  host.broken.add("get");
  expect(await plugin.shown()).toEqual(["go on"]);
  expect(await plugin.shown()).toEqual(["go on"]);
  expect(host.logged).toEqual([
    {
      message:
        "Could not use the user message log; the review used the session context",
      details: "RangeError",
    },
  ]);
});

test("message.list wins over the log", async () => {
  const log = fakeLog(async () => undefined);
  const listed = user("listed", "Listed", 40);
  const reader = createV2ContextReader(
    v2([compaction, goOn], {}, () => [listed]),
    signal,
    log,
  );
  expect(await intentIDs(reader, 8)).toEqual(["listed"]);
  expect(log.reads).toEqual([]);
});

test("a child session keeps its brief from the context", async () => {
  const log = fakeLog(async () => undefined);
  const reader = createV2ContextReader(
    v2([user("brief", "Fix the parser", 20)], { parentID: "ses_parent" }),
    signal,
    log,
  );
  expect(await intentIDs(reader, 8)).toEqual(["brief"]);
  expect(log.reads).toEqual([]);
});

test("a staged undo cuts the context and the listed messages too", async () => {
  const messages = [goal, assistant, goOn, user("later", "Later", 40)];
  const newestFirst = [...messages].reverse();
  const shown = (messageID: string, list?: () => unknown[]): Promise<unknown> =>
    intentIDs(
      createV2ContextReader(
        v2(messages, { revert: { messageID } }, list),
        signal,
      ),
      8,
    );
  const listed = (): unknown[] => newestFirst;
  expect(await shown("go-on")).toEqual(["goal"]);
  expect(await shown("go-on", listed)).toEqual(["goal"]);
  expect(await shown("reply")).toEqual(["goal"]);
  expect(await shown("older")).toEqual([]);
  expect(await shown("older", listed)).toEqual([]);
});
