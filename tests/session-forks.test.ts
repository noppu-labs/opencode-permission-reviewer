import { expect, test } from "bun:test";
import type {
  MessageListInput,
  SessionInfo,
  SessionMessageInfo,
  SessionMessagesResponse,
} from "@opencode/client";
import { createV2SessionModelReader } from "../src/adapters/opencode/v2/session-model-reader.ts";
import { KnownStarts } from "../src/adapters/opencode/v2/session-start.ts";
import {
  mainSessionModel,
  type SessionModelReader,
} from "../src/modules/review/services/main-session-model.ts";
import { compactedAt, info, user } from "./v2-user-message-log-fixture.ts";

const signal: AbortSignal = new AbortController().signal;

type SessionEntry = SessionInfo | undefined | { reject: unknown };

interface Host {
  sessions: Record<string, SessionEntry>;
  contexts: Record<string, SessionMessageInfo[]>;
  contextCalls: string[];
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
    return {
      data: ordered.slice(0, limit),
      cursor: { next: ordered.length > limit ? "next" : null },
    };
  };
}

function readerFor(
  host: Host,
  starts = new KnownStarts(),
  listed = false,
): SessionModelReader {
  const client = {
    session: {
      get: async (input: { sessionID: string }): Promise<SessionInfo> => {
        const entry = host.sessions[input.sessionID];
        if (entry === undefined) return Promise.reject({ _tag: "gone" });
        if ("reject" in entry) return Promise.reject(entry.reject);
        return entry;
      },
      context: async (input: {
        sessionID: string;
      }): Promise<SessionMessageInfo[]> => {
        host.contextCalls.push(input.sessionID);
        return host.contexts[input.sessionID] ?? [];
      },
    },
    ...(listed
      ? {
          message: {
            list: async (
              input: MessageListInput,
            ): Promise<SessionMessagesResponse> =>
              paginated(host.contexts[input.sessionID] ?? [])(input),
          },
        }
      : {}),
  };
  return createV2SessionModelReader(client, signal, starts);
}

function forkInfo(
  id: string,
  source: string,
  model: string,
  created = 100,
): SessionInfo {
  const slash = model.indexOf("/");
  return info({
    id,
    fork: {
      sessionID: source,
      boundary: { type: "before", messageID: "msg_0" },
    },
    time: { created, updated: created },
    model: { providerID: model.slice(0, slash), id: model.slice(slash + 1) },
  });
}

function modelInfo(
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

function answer(model: string, created: number): SessionMessageInfo {
  const slash = model.indexOf("/");
  return {
    type: "assistant",
    id: `answer_${created}`,
    agent: "build",
    time: { created },
    model: { providerID: model.slice(0, slash), id: model.slice(slash + 1) },
    content: [],
  };
}

test("a V2 fork of a subagent in which nothing ran is not known", async () => {
  const host: Host = {
    sessions: {
      main: modelInfo("main", "fixture/model-a"),
      sub: modelInfo("sub", "fixture/model-b", { parentID: "main" }),
      fork: forkInfo("fork", "sub", "fixture/model-c"),
    },
    contexts: {
      main: [user("own", "Fix the parser", 1)],
      fork: [],
    },
    contextCalls: [],
  };
  expect(await mainSessionModel(readerFor(host), "fork")).toBeUndefined();
});

test("a V2 fork of a subagent after the user writes uses the main session's model", async () => {
  const host: Host = {
    sessions: {
      main: modelInfo("main", "fixture/model-a"),
      sub: modelInfo("sub", "fixture/model-b", { parentID: "main" }),
      fork: forkInfo("fork", "sub", "fixture/model-c"),
    },
    contexts: {
      main: [user("own", "Fix the parser", 1)],
      fork: [user("fork_own", "Fix the parser", 150)],
    },
    contextCalls: [],
  };
  expect(await mainSessionModel(readerFor(host), "fork")).toBe(
    "fixture/model-a",
  );
});

test("a V2 fork of a fork of a subagent uses the main session's model", async () => {
  const host: Host = {
    sessions: {
      main: modelInfo("main", "fixture/model-a"),
      sub: modelInfo("sub", "fixture/model-b", { parentID: "main" }),
      first: forkInfo("first", "sub", "fixture/model-c", 100),
      second: forkInfo("second", "first", "fixture/model-d", 200),
    },
    contexts: {
      main: [user("own", "Fix the parser", 1)],
      second: [user("fork_own", "Fix the parser", 250)],
    },
    contextCalls: [],
  };
  expect(await mainSessionModel(readerFor(host), "second")).toBe(
    "fixture/model-a",
  );
});

test("a V2 fork of a session with sessionOrigin keeps its own model", async () => {
  const host: Host = {
    sessions: {
      main: modelInfo("main", "fixture/model-a"),
      source: modelInfo("source", "fixture/model-b"),
      fork: forkInfo("fork", "source", "fixture/model-c"),
    },
    contexts: {
      source: [
        user("origin", "Open", 1, { sessionOrigin: { sessionID: "main" } }),
      ],
      fork: [user("fork_own", "Fix the parser", 150)],
    },
    contextCalls: [],
  };
  expect(await mainSessionModel(readerFor(host), "fork")).toBe(
    "fixture/model-c",
  );
});

test("a V2 fork of an old compacted session keeps its own model without reading the source's start", async () => {
  const host: Host = {
    sessions: {
      source: modelInfo("source", "fixture/model-b"),
      fork: forkInfo("fork", "source", "fixture/model-c"),
    },
    contexts: {
      source: [compactedAt(10)],
      fork: [user("fork_own", "Fix the parser", 150)],
    },
    contextCalls: [],
  };
  expect(await mainSessionModel(readerFor(host), "fork")).toBe(
    "fixture/model-c",
  );
  expect(host.contextCalls).toEqual(["fork"]);
});

test.each(["SessionNotFoundError", "Session.NotFoundError"])(
  "a V2 fork whose source is gone with %s keeps its own model",
  async (tag) => {
    const host: Host = {
      sessions: {
        fork: forkInfo("fork", "gone", "fixture/model-c"),
        gone: { reject: { _tag: tag } },
      },
      contexts: {
        fork: [user("fork_own", "Fix the parser", 150)],
      },
      contextCalls: [],
    };
    expect(await mainSessionModel(readerFor(host), "fork")).toBe(
      "fixture/model-c",
    );
  },
);

test("a V2 fork whose source fails for another reason is not known", async () => {
  const host: Host = {
    sessions: {
      fork: forkInfo("fork", "broken", "fixture/model-c"),
      broken: { reject: new Error("session read failed") },
    },
    contexts: {
      fork: [user("fork_own", "Fix the parser", 150)],
    },
    contextCalls: [],
  };
  expect(await mainSessionModel(readerFor(host), "fork")).toBeUndefined();
});

test("a V2 fork of a child whose parent is empty follows the source's first message on both paths", async () => {
  for (const listed of [false, true]) {
    const host: Host = {
      sessions: {
        parent: modelInfo("parent", "fixture/model-a"),
        source: modelInfo("source", "fixture/model-b", { parentID: "parent" }),
        fork: forkInfo("fork", "source", "fixture/model-c"),
      },
      contexts: {
        parent: [],
        source: [user("source_own", "Fix the parser", 1)],
        fork: [user("fork_own", "Fix the parser", 150)],
      },
      contextCalls: [],
    };
    expect(
      await mainSessionModel(
        readerFor(host, new KnownStarts(), listed),
        "fork",
      ),
    ).toBe("fixture/model-a");
  }
});

test("a V2 fork of a child prompted by another session gives no model when the models differ on both paths", async () => {
  for (const listed of [false, true]) {
    const host: Host = {
      sessions: {
        parent: modelInfo("parent", "fixture/model-a"),
        child: modelInfo("child", "fixture/model-b", { parentID: "parent" }),
        sender: modelInfo("sender", "fixture/model-c"),
        fork: forkInfo("fork", "child", "fixture/model-d"),
      },
      contexts: {
        parent: [user("own", "Fix the parser", 1)],
        child: [
          user("origin", "Open", 1, {
            sessionOrigin: { sessionID: "sender" },
          }),
        ],
        sender: [user("own", "Fix the parser", 1)],
        fork: [user("fork_own", "Fix the parser", 150)],
      },
      contextCalls: [],
    };
    expect(
      await mainSessionModel(
        readerFor(host, new KnownStarts(), listed),
        "fork",
      ),
    ).toBeUndefined();
  }
});

test.each<[string, SessionEntry]>([
  ["an ordinary source", modelInfo("source", "fixture/model-source")],
  ["a gone source", { reject: { _tag: "SessionNotFoundError" } }],
])(
  "a V2 fork without a stored model uses its own newest answer with %s",
  async (_name, source) => {
    const host: Host = {
      sessions: {
        fork: info({
          id: "fork",
          fork: {
            sessionID: "source",
            boundary: { type: "before", messageID: "msg_0" },
          },
          time: { created: 100, updated: 100 },
        }),
        source,
      },
      contexts: {
        fork: [
          user("fork_own", "Fix the parser", 150),
          answer("fixture/fork-answer", 151),
        ],
        source: [answer("fixture/source-answer", 5)],
      },
      contextCalls: [],
    };
    expect(await mainSessionModel(readerFor(host), "fork")).toBe(
      "fixture/fork-answer",
    );
  },
);
