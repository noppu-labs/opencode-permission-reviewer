import { expect, test } from "bun:test";
import type {
  MessageListInput,
  SessionInfo,
  SessionMessageInfo,
  SessionMessageSynthetic,
  SessionMessagesResponse,
  SessionMessageUser,
} from "@opencode/client";
import { createV2SessionModelReader } from "../src/adapters/opencode/v2/session-model-reader.ts";
import { KnownStarts } from "../src/adapters/opencode/v2/session-start.ts";
import {
  mainSessionModel,
  type SessionModelReader,
} from "../src/modules/review/services/main-session-model.ts";
import {
  compactedAt,
  FakeHost,
  info,
  user,
} from "./v2-user-message-log-fixture.ts";

const signal: AbortSignal = new AbortController().signal;
const AUTOMATION = {
  source: "automation",
  automation: {
    id: "aut_1",
    name: "nightly",
    run: 1,
    dueAt: 1_000,
    late: false,
    trigger: "schedule",
  },
};
const GOAL = { source: "goal", goalID: "goal_1" };

function synthetic(
  id: string,
  metadata?: SessionMessageSynthetic["metadata"],
  created = 1,
): SessionMessageInfo {
  return {
    type: "synthetic",
    id,
    text: "notice",
    time: { created },
    ...(metadata === undefined ? {} : { metadata }),
  };
}

function otherMessage(
  type: string,
  id = `m_${type}`,
  created = 1,
): SessionMessageInfo {
  return { type, id, time: { created } } as unknown as SessionMessageInfo;
}

function paginated(
  messages: SessionMessageInfo[],
): (input: MessageListInput) => SessionMessagesResponse {
  return (input: MessageListInput): SessionMessagesResponse => {
    const matching = input.type
      ? messages.filter((message) => message.type === input.type)
      : messages;
    const ordered = input.order === "desc" ? [...matching].reverse() : matching;
    const limit = input.limit ?? ordered.length;
    const page = ordered.slice(0, limit);
    return {
      data: page,
      cursor: { next: ordered.length > limit ? "next" : null },
    };
  };
}

interface ReaderOptions {
  context?: SessionMessageInfo[];
  list?: SessionMessageInfo[];
  earlier?: (id: string) => Promise<boolean>;
  starts?: KnownStarts;
  session?: SessionInfo | undefined;
}

interface ReaderResult {
  reader: SessionModelReader;
  starts: KnownStarts;
  earlierCalls: () => number;
  listCalls: () => number;
}

function v2Reader(options: ReaderOptions = {}): ReaderResult {
  const starts = options.starts ?? new KnownStarts();
  let earlierCalls = 0;
  let listCalls = 0;
  const session =
    "session" in options ? options.session : info({ id: "ses_main" });
  const context = options.context ?? [];
  const message =
    options.list === undefined
      ? undefined
      : {
          list: async (
            input: MessageListInput,
          ): Promise<SessionMessagesResponse> => {
            listCalls += 1;
            return paginated(options.list ?? [])(input);
          },
        };
  const client = {
    session: {
      get: async (): Promise<SessionInfo> => {
        if (session === undefined) throw { _tag: "SessionNotFoundError" };
        return session;
      },
      context: async (): Promise<SessionMessageInfo[]> => context,
    },
    ...(message === undefined ? {} : { message }),
  };
  const earlier = options.earlier;
  const reader = createV2SessionModelReader(
    client,
    signal,
    starts,
    earlier === undefined
      ? undefined
      : async (id: string): Promise<boolean> => {
          earlierCalls += 1;
          return earlier(id);
        },
  );
  return {
    reader,
    starts,
    earlierCalls: () => earlierCalls,
    listCalls: () => listCalls,
  };
}

function both(
  messages: SessionMessageInfo[],
  extra: ReaderOptions = {},
): { context: SessionModelReader; list: SessionModelReader } {
  return {
    context: v2Reader({ ...extra, context: messages }).reader,
    list: v2Reader({
      ...extra,
      context: messages,
      list: messages,
    }).reader,
  };
}

test("V2 startedBy step 1: an own user message in the context or the list is user", async () => {
  const readers = both([user("own", "Fix the parser", 1)]);
  expect(await readers.context.startedBy("ses_main")).toEqual({ by: "user" });
  expect(await readers.list.startedBy("ses_main")).toEqual({ by: "user" });
});

test("V2 startedBy step 2: an earlier own message in the log makes a compacted session user", async () => {
  const earlier = async (): Promise<boolean> => true;
  const context = v2Reader({
    context: [compactedAt(10)],
    earlier,
  });
  expect(await context.reader.startedBy("ses_main")).toEqual({ by: "user" });
  const list = v2Reader({
    context: [compactedAt(10)],
    list: [compactedAt(10)],
    earlier,
  });
  expect(await list.reader.startedBy("ses_main")).toEqual({ by: "unknown" });
  expect(list.earlierCalls()).toBe(0);
  const listedOwn = v2Reader({
    context: [compactedAt(10)],
    list: [user("own", "Fix the parser", 1), compactedAt(10)],
  });
  expect(await listedOwn.reader.startedBy("ses_main")).toEqual({ by: "user" });
});

test("V2 startedBy step 2: no log, an empty log, or a rejecting log stays unknown", async () => {
  for (const options of [
    { context: [compactedAt(10)] },
    { context: [compactedAt(10)], earlier: async () => false },
    {
      context: [compactedAt(10)],
      earlier: async () => Promise.reject(new Error("log failed")),
    },
  ]) {
    expect(await v2Reader(options).reader.startedBy("ses_main")).toEqual({
      by: "unknown",
    });
  }
});

test("V2 startedBy step 3: the oldest sessionOrigin sender wins in context and list", async () => {
  const messages = [
    user("first", "One", 1, { sessionOrigin: { sessionID: "ses_first" } }),
    user("second", "Two", 2, { sessionOrigin: { sessionID: "ses_second" } }),
  ];
  const readers = both(messages);
  expect(await readers.context.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_first",
  });
  expect(await readers.list.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_first",
  });
});

test("V2 startedBy step 3: a remembered sender survives empty and goal contexts, then a compaction", async () => {
  const starts = new KnownStarts();
  const origin = v2Reader({
    context: [
      user("origin", "Open", 1, { sessionOrigin: { sessionID: "ses_sender" } }),
    ],
    starts,
  });
  expect(await origin.reader.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });
  const empty = v2Reader({ context: [], starts });
  expect(await empty.reader.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });
  const goal = v2Reader({
    context: [synthetic("goal", GOAL)],
    starts,
  });
  expect(await goal.reader.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });
  const compacted = v2Reader({ context: [compactedAt(10)], starts });
  expect(await compacted.reader.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });
  const listed = v2Reader({
    context: [compactedAt(10)],
    list: [],
    starts,
  });
  expect(await listed.reader.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });
});

test("V2 startedBy step 3: an own message in the log wins over an origin in the context", async () => {
  const reader = v2Reader({
    context: [
      user("origin", "Open", 1, { sessionOrigin: { sessionID: "ses_sender" } }),
    ],
    earlier: async () => true,
  });
  expect(await reader.reader.startedBy("ses_main")).toEqual({ by: "user" });
});

const SWITCHES = [
  otherMessage("agent-switched", "a", 1),
  otherMessage("model-switched", "m", 2),
  otherMessage("location-switched", "l", 3),
];

test("V2 startedBy step 4: a session in which nothing ran is nobody on both paths", async () => {
  for (const messages of [[], SWITCHES]) {
    const readers = both(messages);
    expect(await readers.context.startedBy("ses_main")).toEqual({
      by: "nobody",
    });
    expect(await readers.list.startedBy("ses_main")).toEqual({ by: "nobody" });
  }
});

test("V2 startedBy step 5: a synthetic goal message is user on both paths", async () => {
  const readers = both([synthetic("goal", GOAL)]);
  expect(await readers.context.startedBy("ses_main")).toEqual({ by: "user" });
  expect(await readers.list.startedBy("ses_main")).toEqual({ by: "user" });
});

test("V2 startedBy step 5: a synthetic message with a goalID and another source is unknown on both paths", async () => {
  const readers = both([
    synthetic("goal", { source: "automation", goalID: "goal_1" }),
  ]);
  expect(await readers.context.startedBy("ses_main")).toEqual({
    by: "unknown",
  });
  expect(await readers.list.startedBy("ses_main")).toEqual({ by: "unknown" });
});

test("V2 startedBy step 5: a goal set with attachments as a user message is user", async () => {
  const message = {
    ...user("goal", "Push the branch", 1, GOAL),
    files: [
      {
        name: "notes.txt",
        data: "",
        mime: "text/plain",
        source: { type: "inline" },
      },
    ],
  } satisfies SessionMessageUser;
  const readers = both([message]);
  expect(await readers.context.startedBy("ses_main")).toEqual({ by: "user" });
  expect(await readers.list.startedBy("ses_main")).toEqual({ by: "user" });
});

test("V2 startedBy: an own user message between the oldest and newest user pages is user on both paths", async () => {
  const messages: SessionMessageInfo[] = Array.from(
    { length: 45 },
    (_, index) =>
      index + 1 === 23
        ? user("own", "Fix the parser", 23)
        : user(`other_${index + 1}`, "From another session", index + 1, {
            sessionOrigin: { sessionID: "ses_other" },
          }),
  );
  const contextStarts = new KnownStarts();
  contextStarts.remember("ses_main", {
    by: "session",
    sessionID: "ses_remembered",
  });
  const context = v2Reader({
    context: messages,
    starts: contextStarts,
  }).reader;
  expect(await context.startedBy("ses_main")).toEqual({ by: "user" });
  expect(contextStarts.get("ses_main")).toBeUndefined();

  const listStarts = new KnownStarts();
  listStarts.remember("ses_main", {
    by: "session",
    sessionID: "ses_remembered",
  });
  const list = v2Reader({
    context: messages,
    list: messages,
    starts: listStarts,
  }).reader;
  expect(await list.startedBy("ses_main")).toEqual({ by: "user" });
  expect(listStarts.get("ses_main")).toBeUndefined();
});

test("V2 startedBy: a sender between the oldest and newest user pages is unknown on the listed path", async () => {
  const messages: SessionMessageInfo[] = Array.from(
    { length: 45 },
    (_, index) =>
      index + 1 === 23
        ? user("origin", "Open", 23, {
            sessionOrigin: { sessionID: "ses_middle" },
          })
        : user(`auto_${index + 1}`, "Auto", index + 1, {
            automation: { id: `aut_${index + 1}` },
          }),
  );
  const readers = both(messages);
  expect(await readers.context.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_middle",
  });
  expect(await readers.list.startedBy("ses_main")).toEqual({ by: "unknown" });
});

test("V2 startedBy: an origin and a later goal message follow the sender", async () => {
  const messages = [
    user("origin", "Open", 1, { sessionOrigin: { sessionID: "ses_sender" } }),
    synthetic("goal", GOAL, 2),
  ];
  const readers = both(messages);
  expect(await readers.context.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });
  expect(await readers.list.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });
});

test.each([
  ["automation", synthetic("auto", AUTOMATION)],
  [
    "a shell result",
    synthetic("shell", {
      source: "shell",
      shellID: "sh_1",
      state: "completed",
    }),
  ],
  ["a btw handoff", synthetic("btw", { source: "btw", sideID: "side_1" })],
  [
    "a subagent result",
    synthetic("subagent", {
      source: "subagent",
      childID: "ses_child",
      agent: "general",
      state: "completed",
    }),
  ],
  ["a synthetic message without metadata", synthetic("plain")],
  ["a type nobody knows", otherMessage("future-type")],
  ["only a completed compaction", compactedAt(10)],
])(
  "V2 startedBy step 6: %s alone is unknown on both paths",
  async (_name, message) => {
    const readers = both([message]);
    expect(await readers.context.startedBy("ses_main")).toEqual({
      by: "unknown",
    });
    expect(await readers.list.startedBy("ses_main")).toEqual({ by: "unknown" });
  },
);

test.each([
  ["a goal without goalID", { source: "goal" }],
  ["a goal with an empty goalID", { source: "goal", goalID: "" }],
  ["a goal with a non-string goalID", { source: "goal", goalID: 7 }],
])("V2 startedBy step 5: %s is unknown", async (_name, metadata) => {
  const readers = both([synthetic("goal", metadata)]);
  expect(await readers.context.startedBy("ses_main")).toEqual({
    by: "unknown",
  });
  expect(await readers.list.startedBy("ses_main")).toEqual({ by: "unknown" });
});

test("V2 startedBy: inherited automation and compaction messages do not count", async () => {
  const fork = info({
    id: "ses_main",
    fork: {
      sessionID: "ses_parent",
      boundary: { type: "before", messageID: "msg_0" },
    },
    time: { created: 100, updated: 100 },
  });
  for (const inherited of [
    synthetic("auto", AUTOMATION, 50),
    compactedAt(50),
  ]) {
    const reader = v2Reader({
      session: fork,
      context: [inherited, otherMessage("agent-switched", "own", 150)],
    });
    expect(await reader.reader.startedBy("ses_main")).toEqual({
      by: "nobody",
    });
  }
});

test("V2 startedBy: an inherited goal message is not a reason", async () => {
  const fork = info({
    id: "ses_main",
    fork: {
      sessionID: "ses_parent",
      boundary: { type: "before", messageID: "msg_0" },
    },
    time: { created: 100, updated: 100 },
  });
  const reader = v2Reader({
    session: fork,
    context: [
      synthetic("goal", GOAL, 50),
      otherMessage("assistant", "own", 150),
    ],
  });
  expect(await reader.reader.startedBy("ses_main")).toEqual({ by: "unknown" });
});

test("V2 startedBy: a session that cannot be read is unknown", async () => {
  const reader = v2Reader({ session: undefined });
  expect(await reader.reader.startedBy("ses_main")).toEqual({ by: "unknown" });
});

function contextOf(host: FakeHost): SessionMessageInfo[] {
  const completed = host.rows.map(
    (row) => row.type === "compaction" && row.status === "completed",
  );
  const start = Math.max(completed.lastIndexOf(true), 0);
  return structuredClone(host.rows.slice(start));
}

function hostReader(
  host: FakeHost,
  plugin: ReturnType<FakeHost["start"]>,
): SessionModelReader {
  const client = {
    session: {
      get: async (): Promise<SessionInfo> => host.session,
      context: async (): Promise<SessionMessageInfo[]> => contextOf(host),
    },
  };
  return createV2SessionModelReader(
    client,
    signal,
    new KnownStarts(),
    async (id: string): Promise<boolean> => {
      const reading = await plugin.log.read(id);
      return reading !== undefined && reading.earlier.length > 0;
    },
  );
}

test("V2 startedBy: the real log keeps only the user's own messages before a compaction", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", "Open", { sessionOrigin: { sessionID: "ses_sender" } });
  await host.send("m2", "Auto", { automation: { id: "aut_1" } });
  host.rows.push(
    user("m3", "Auto context", 3, { automation: { id: "aut_2" } }),
  );
  await host.compact();
  expect((await plugin.log.read("s"))?.earlier).toEqual([]);
  expect(await hostReader(host, plugin).startedBy("s")).toEqual({
    by: "unknown",
  });
});

test("V2 startedBy: the real log keeps the user's own message before a compaction", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", "Fix the parser");
  await host.compact();
  expect((await plugin.log.read("s"))?.earlier).toHaveLength(1);
  expect(await hostReader(host, plugin).startedBy("s")).toEqual({ by: "user" });
});

function sessionWithModel(
  id: string,
  model: string,
  extra: Partial<SessionInfo> = {},
): SessionInfo {
  const slash = model.indexOf("/");
  return info({
    id,
    model: { providerID: model.slice(0, slash), id: model.slice(slash + 1) },
    ...extra,
  });
}

interface FixtureSession {
  session: SessionInfo;
  messages: SessionMessageInfo[];
}

function multiReaderPaths(
  sessions: Record<string, FixtureSession>,
  earlier?: (id: string) => Promise<boolean>,
  starts = new KnownStarts(),
): { context: SessionModelReader; list: SessionModelReader } {
  const build = (listed: boolean): SessionModelReader => {
    const client = {
      session: {
        get: async (input: { sessionID: string }): Promise<SessionInfo> => {
          const entry = sessions[input.sessionID];
          if (entry === undefined) throw { _tag: "SessionNotFoundError" };
          return entry.session;
        },
        context: async (input: {
          sessionID: string;
        }): Promise<SessionMessageInfo[]> =>
          sessions[input.sessionID]?.messages ?? [],
      },
      ...(listed
        ? {
            message: {
              list: async (
                input: MessageListInput,
              ): Promise<SessionMessagesResponse> =>
                paginated(sessions[input.sessionID]?.messages ?? [])(input),
            },
          }
        : {}),
    };
    return createV2SessionModelReader(client, signal, starts, earlier);
  };
  return { context: build(false), list: build(true) };
}

test("V2 mainSessionModel: a session in which nothing ran gives no model on both paths", async () => {
  const session = sessionWithModel("ses_main", "fixture/model-a");
  for (const messages of [[], SWITCHES]) {
    const readers = both(messages, { session });
    expect(await mainSessionModel(readers.context, "ses_main")).toBeUndefined();
    expect(await mainSessionModel(readers.list, "ses_main")).toBeUndefined();
  }
});

test("V2 mainSessionModel: a child with an own message uses an empty or switch-only parent's model on both paths", async () => {
  for (const parentMessages of [[], SWITCHES]) {
    const readers = multiReaderPaths({
      parent: {
        session: sessionWithModel("parent", "fixture/model-a"),
        messages: parentMessages,
      },
      child: {
        session: sessionWithModel("child", "fixture/model-b", {
          parentID: "parent",
        }),
        messages: [user("own", "Fix the parser", 1)],
      },
    });
    for (const path of ["context", "list"] as const)
      expect(await mainSessionModel(readers[path], "child")).toBe(
        "fixture/model-a",
      );
  }
});

test("V2 mainSessionModel: a child of an empty parent follows the first message's sender on both paths", async () => {
  const readers = multiReaderPaths({
    parent: {
      session: sessionWithModel("parent", "fixture/model-parent"),
      messages: [],
    },
    child: {
      session: sessionWithModel("child", "fixture/model-child", {
        parentID: "parent",
      }),
      messages: [
        user("origin", "Open", 1, { sessionOrigin: { sessionID: "sender" } }),
      ],
    },
    sender: {
      session: sessionWithModel("sender", "fixture/model-sender", {
        parentID: "root",
      }),
      messages: [user("sender_own", "Fix", 1)],
    },
    root: {
      session: sessionWithModel("root", "fixture/model-root"),
      messages: [user("root_own", "Fix", 1)],
    },
  });
  for (const path of ["context", "list"] as const)
    expect(await mainSessionModel(readers[path], "child")).toBe(
      "fixture/model-root",
    );
});

test("V2 mainSessionModel: a child with an automation message or no messages gives an empty parent no model on both paths", async () => {
  for (const childMessages of [[], [synthetic("auto", AUTOMATION)]]) {
    const readers = multiReaderPaths({
      parent: {
        session: sessionWithModel("parent", "fixture/model-a"),
        messages: [],
      },
      child: {
        session: sessionWithModel("child", "fixture/model-b", {
          parentID: "parent",
        }),
        messages: childMessages,
      },
    });
    for (const path of ["context", "list"] as const)
      expect(await mainSessionModel(readers[path], "child")).toBeUndefined();
  }
});

test("V2 mainSessionModel: a parent with a subagent summary gives no model although the child wrote on both paths", async () => {
  const readers = multiReaderPaths({
    parent: {
      session: sessionWithModel("parent", "fixture/model-a"),
      messages: [
        synthetic("sub", {
          source: "subagent",
          childID: "child",
          agent: "general",
          state: "completed",
        }),
      ],
    },
    child: {
      session: sessionWithModel("child", "fixture/model-b", {
        parentID: "parent",
      }),
      messages: [user("own", "Fix the parser", 1)],
    },
  });
  for (const path of ["context", "list"] as const)
    expect(await mainSessionModel(readers[path], "child")).toBeUndefined();
});

test("V2 mainSessionModel: a grandchild follows the child's first message through an empty parent on both paths", async () => {
  const readers = multiReaderPaths({
    parent: {
      session: sessionWithModel("parent", "fixture/model-a"),
      messages: [],
    },
    child: {
      session: sessionWithModel("child", "fixture/model-b", {
        parentID: "parent",
      }),
      messages: [user("child_own", "Fix", 1)],
    },
    grandchild: {
      session: sessionWithModel("grandchild", "fixture/model-c", {
        parentID: "child",
      }),
      messages: [user("grandchild_own", "Fix", 2)],
    },
  });
  for (const path of ["context", "list"] as const)
    expect(await mainSessionModel(readers[path], "grandchild")).toBe(
      "fixture/model-a",
    );
});

test("V2 mainSessionModel: a compacted child whose own message is in the log uses the empty parent's model", async () => {
  const readers = multiReaderPaths(
    {
      parent: {
        session: sessionWithModel("parent", "fixture/model-a"),
        messages: [],
      },
      child: {
        session: sessionWithModel("child", "fixture/model-b", {
          parentID: "parent",
        }),
        messages: [compactedAt(10)],
      },
    },
    async (id: string): Promise<boolean> => id === "child",
  );
  expect(await mainSessionModel(readers.context, "child")).toBe(
    "fixture/model-a",
  );
});

function rememberedSender(cContext: SessionMessageInfo[]): {
  first: SessionModelReader;
  later: SessionModelReader;
} {
  const starts = new KnownStarts();
  const a = sessionWithModel("ses_a", "fixture/model-a");
  const b = sessionWithModel("ses_b", "fixture/model-b");
  const c = sessionWithModel("ses_c", "fixture/model-c");
  const first = multiReaderPaths(
    {
      ses_a: { session: a, messages: [user("own", "Fix", 1)] },
      ses_b: {
        session: b,
        messages: [
          user("open", "Open", 1, { sessionOrigin: { sessionID: "ses_a" } }),
        ],
      },
    },
    undefined,
    starts,
  ).context;
  const later = multiReaderPaths(
    {
      ses_a: { session: a, messages: [user("own", "Fix", 1)] },
      ses_b: {
        session: b,
        messages: [
          compactedAt(10),
          user("from_c", "From C", 11, {
            sessionOrigin: { sessionID: "ses_c" },
          }),
        ],
      },
      ses_c: { session: c, messages: cContext },
    },
    undefined,
    starts,
  ).context;
  return { first, later };
}

test("V2 startedBy: a remembered sender comes before an origin that appears after a compaction", async () => {
  const { first, later } = rememberedSender([user("c_own", "Fix", 1)]);
  expect(await mainSessionModel(first, "ses_b")).toBe("fixture/model-a");
  expect(await mainSessionModel(later, "ses_b")).toBe("fixture/model-a");
});

test("V2 startedBy: a remembered sender stops a circle when another session started it", async () => {
  const { first, later } = rememberedSender([
    user("open_c", "Open", 1, { sessionOrigin: { sessionID: "ses_b" } }),
  ]);
  expect(await mainSessionModel(first, "ses_b")).toBe("fixture/model-a");
  expect(await mainSessionModel(later, "ses_c")).toBe("fixture/model-a");
});
