import { expect, test } from "bun:test";
import { createV2ContextReader } from "../src/adapters/opencode/v2/context-reader.ts";
import { defined } from "./helpers.ts";
import { intentIDs } from "./intent-ids.ts";
import { host } from "./v2-user-message-log-fixture.ts";

type V2Context = Parameters<typeof createV2ContextReader>[0];
type IntentLog = NonNullable<Parameters<typeof createV2ContextReader>[2]>;
type LogSync = Parameters<IntentLog["sync"]>;
type Logged = Awaited<ReturnType<IntentLog["recent"]>>[number];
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

const compaction = {
  type: "compaction",
  id: "compact",
  status: "completed",
  time: { created: 30 },
};
const goOn = {
  type: "user",
  id: "go-on",
  text: "go on",
  time: { created: 31 },
};

function logged(id: string, text: string, created: number): Logged {
  return { id, text, time: { created } };
}

interface FakeLog extends IntentLog {
  readonly syncs: LogSync[];
  readonly recents: string[];
}

interface Failures {
  sync?: () => Promise<void>;
  recent?: () => Promise<Logged[]>;
}

function fakeLog(held: Logged[] = [], failures: Failures = {}): FakeLog {
  const entries = [...held];
  const syncs: LogSync[] = [];
  const recents: string[] = [];
  return {
    syncs,
    recents,
    async sync(session: LogSync[0], context: LogSync[1]): Promise<void> {
      syncs.push([session, context]);
      if (failures.sync) return failures.sync();
      const known = new Set(entries.map((entry) => entry.id));
      for (const message of context) {
        if (message.type !== "user" || known.has(message.id)) continue;
        entries.push({
          id: message.id,
          text: message.text,
          time: message.time,
        });
      }
    },
    async recent(sessionID: string): Promise<Logged[]> {
      recents.push(sessionID);
      return failures.recent ? failures.recent() : entries;
    },
  };
}

test("in-process intent includes messages from before a compaction", async () => {
  const log = fakeLog([
    logged("goal", "Fix the parser", 10),
    logged("limit", "Do not touch release scripts", 20),
  ]);
  const context = [compaction, goOn] as unknown as LogSync[1];
  const reader = createV2ContextReader(v2(context), signal, log);
  expect(await intentIDs(reader, 8)).toEqual(["goal", "limit", "go-on"]);
  expect(log.syncs).toHaveLength(1);
  expect(log.syncs[0]?.[0].id).toBe("session");
  expect(log.syncs[0]?.[1]).toBe(context);
  expect(log.recents).toEqual(["session"]);
});

test("an automatic compaction without a new message still yields the goal", async () => {
  const log = fakeLog([logged("goal", "Fix the parser", 10)]);
  const reader = createV2ContextReader(v2([compaction]), signal, log);
  expect(await intentIDs(reader, 8)).toEqual(["goal"]);
});

test("a failing or hanging log falls back to the context", async () => {
  const rejectedSync = fakeLog([logged("goal", "Goal", 10)], {
    sync: async () => {
      throw new Error("storage is down");
    },
  });
  const afterSync = createV2ContextReader(
    v2([compaction, goOn]),
    signal,
    rejectedSync,
  );
  expect(await intentIDs(afterSync, 8)).toEqual(["go-on"]);
  expect(rejectedSync.syncs).toHaveLength(1);
  expect(rejectedSync.recents).toEqual([]);

  const rejectedRecent = fakeLog([logged("goal", "Goal", 10)], {
    recent: async () => {
      throw new Error("storage is down");
    },
  });
  const afterRecent = createV2ContextReader(
    v2([compaction, goOn]),
    signal,
    rejectedRecent,
  );
  expect(await intentIDs(afterRecent, 8)).toEqual(["go-on"]);

  const hangingRecent = fakeLog([logged("goal", "Goal", 10)], {
    recent: () => new Promise<Logged[]>(() => undefined),
  });
  const afterHang = createV2ContextReader(
    v2([compaction, goOn]),
    signal,
    hangingRecent,
  );
  expect(await intentIDs(afterHang, 8)).toEqual(["go-on"]);

  const emptyRecent = fakeLog([], { recent: async () => [] });
  const afterEmpty = createV2ContextReader(
    v2([compaction, goOn]),
    signal,
    emptyRecent,
  );
  expect(await intentIDs(afterEmpty, 8)).toEqual(["go-on"]);
});

test("a log that fails in reviews is reported once per instance", async () => {
  const { start, storage, logged: lines } = host();
  storage.broken = "scan";
  const reader = createV2ContextReader(
    v2([compaction, goOn], { id: "s" }),
    signal,
    start(),
  );
  expect(await intentIDs(reader, 8)).toEqual(["go-on"]);
  expect(await intentIDs(reader, 8)).toEqual(["go-on"]);
  expect(lines).toEqual([
    "Could not use the user message log; the review used the session context",
  ]);
});

test("message.list wins over the log", async () => {
  const log = fakeLog([logged("goal", "Goal", 10)]);
  const reader = createV2ContextReader(
    v2([compaction, goOn], {}, () => [
      { type: "user", id: "listed", text: "Listed", time: { created: 40 } },
    ]),
    signal,
    log,
  );
  expect(await intentIDs(reader, 8)).toEqual(["listed"]);
  expect(log.syncs).toEqual([]);
  expect(log.recents).toEqual([]);
});

test("a parent session is read from its own log", async () => {
  const log = fakeLog([logged("goal", "Goal", 10)]);
  const reader = createV2ContextReader(
    v2([compaction], { id: "ses_parent" }),
    signal,
    log,
  );
  expect(await intentIDs(reader, 8)).toEqual(["goal"]);
  expect(log.syncs[0]?.[0].id).toBe("ses_parent");
  expect(log.recents).toEqual(["ses_parent"]);
});

test("a child session keeps its brief from the context", async () => {
  const log = fakeLog([logged("goal", "Goal", 10)]);
  const reader = createV2ContextReader(
    v2(
      [
        {
          type: "user",
          id: "brief",
          text: "Fix the parser",
          time: { created: 20 },
        },
      ],
      { parentID: "ses_parent" },
    ),
    signal,
    log,
  );
  expect(await intentIDs(reader, 8)).toEqual(["brief"]);
  expect(log.syncs).toEqual([]);
  expect(log.recents).toEqual([]);
});
