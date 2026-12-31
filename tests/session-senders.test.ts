import { expect, test } from "bun:test";
import type {
  MessageListInput,
  SessionInfo,
  SessionMessageInfo,
  SessionMessageSynthetic,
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

function synthetic(
  id: string,
  metadata: SessionMessageSynthetic["metadata"],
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

function modelSession(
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

interface Fixture {
  session: SessionInfo;
  messages: SessionMessageInfo[];
}

function readersFor(sessions: Record<string, Fixture>): {
  context: SessionModelReader;
  list: SessionModelReader;
} {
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
    return createV2SessionModelReader(client, signal, new KnownStarts());
  };
  return { context: build(false), list: build(true) };
}

function runBoth(
  sessions: Record<string, Fixture>,
  id: string,
): Promise<(string | undefined)[]> {
  const readers = readersFor(sessions);
  return Promise.all([
    mainSessionModel(readers.context, id),
    mainSessionModel(readers.list, id),
  ]);
}

function senderCase(sender?: Fixture): Record<string, Fixture> {
  return {
    parent: {
      session: modelSession("parent", "fixture/model-a"),
      messages: [user("own", "Fix the parser", 1)],
    },
    child: {
      session: modelSession("child", "fixture/model-b", {
        parentID: "parent",
      }),
      messages: [
        user("origin", "Open", 1, { sessionOrigin: { sessionID: "sender" } }),
      ],
    },
    ...(sender === undefined ? {} : { sender }),
  };
}

const ownSender: Fixture = {
  session: modelSession("sender", "fixture/model-a"),
  messages: [user("own", "Fix the parser", 1)],
};

test("V2 mainSessionModel: a child prompted by another session uses the model both ways agree on in both paths", async () => {
  expect(await runBoth(senderCase(ownSender), "child")).toEqual([
    "fixture/model-a",
    "fixture/model-a",
  ]);
});

test("V2 mainSessionModel: a child prompted by another session gives no model when the models differ in both paths", async () => {
  const sender = {
    session: modelSession("sender", "fixture/model-c"),
    messages: [user("own", "Fix the parser", 1)],
  };
  expect(await runBoth(senderCase(sender), "child")).toEqual([
    undefined,
    undefined,
  ]);
});

test("V2 mainSessionModel: a child prompted by another session gives no model when one way is not known in both paths", async () => {
  const unknownSender = {
    session: modelSession("sender", "fixture/model-a"),
    messages: [synthetic("auto", AUTOMATION)],
  };
  const unknownParent = senderCase(ownSender);
  unknownParent.parent = {
    session: modelSession("parent", "fixture/model-a"),
    messages: [synthetic("auto", AUTOMATION)],
  };
  const cases = [
    senderCase(unknownSender),
    unknownParent,
    senderCase(undefined),
  ];
  for (const sessions of cases)
    expect(await runBoth(sessions, "child")).toEqual([undefined, undefined]);
});

test("V2 mainSessionModel: a sender that is a subagent of the parent's main session gives that model in both paths", async () => {
  const sender = {
    session: modelSession("sender", "fixture/model-c", { parentID: "parent" }),
    messages: [user("own", "Fix the parser", 1)],
  };
  expect(await runBoth(senderCase(sender), "child")).toEqual([
    "fixture/model-a",
    "fixture/model-a",
  ]);
});

test("V2 mainSessionModel: a child prompted by its own parent uses the parent's model in both paths", async () => {
  const sessions: Record<string, Fixture> = {
    parent: {
      session: modelSession("parent", "fixture/model-a"),
      messages: [user("own", "Fix the parser", 1)],
    },
    child: {
      session: modelSession("child", "fixture/model-b", {
        parentID: "parent",
      }),
      messages: [
        user("origin", "Open", 1, {
          sessionOrigin: { sessionID: "parent" },
        }),
      ],
    },
  };
  expect(await runBoth(sessions, "child")).toEqual([
    "fixture/model-a",
    "fixture/model-a",
  ]);
});

test("V2 mainSessionModel: an ordinary subagent of a child prompted by another session gives no model when the models differ in both paths", async () => {
  const sessions: Record<string, Fixture> = {
    ...senderCase({
      session: modelSession("sender", "fixture/model-c"),
      messages: [user("own", "Fix the parser", 1)],
    }),
    grandchild: {
      session: modelSession("grandchild", "fixture/model-d", {
        parentID: "child",
      }),
      messages: [user("own", "Fix the parser", 2)],
    },
  };
  expect(await runBoth(sessions, "grandchild")).toEqual([undefined, undefined]);
});

test("V2 mainSessionModel: a child of a session in which nothing ran prompted by another session follows the sender in both paths", async () => {
  const sessions: Record<string, Fixture> = {
    parent: {
      session: modelSession("parent", "fixture/model-parent"),
      messages: [],
    },
    child: {
      session: modelSession("child", "fixture/model-b", {
        parentID: "parent",
      }),
      messages: [
        user("origin", "Open", 1, { sessionOrigin: { sessionID: "sender" } }),
      ],
    },
    sender: {
      session: modelSession("sender", "fixture/model-sender"),
      messages: [user("own", "Fix the parser", 1)],
    },
  };
  expect(await runBoth(sessions, "child")).toEqual([
    "fixture/model-sender",
    "fixture/model-sender",
  ]);
});

test("V2 mainSessionModel: prompts without another sender keep the main session's model in both paths", async () => {
  const main: Fixture = {
    session: modelSession("main", "fixture/model-a"),
    messages: [user("own", "Fix the parser", 1)],
  };
  const child: Fixture = {
    session: modelSession("child", "fixture/model-b", { parentID: "main" }),
    messages: [user("own", "Fix the parser", 2)],
  };
  const cases: Array<[Record<string, Fixture>, string]> = [
    [{ main, child }, "child"],
    [
      {
        main,
        child,
        grandchild: {
          session: modelSession("grandchild", "fixture/model-c", {
            parentID: "child",
          }),
          messages: [user("own", "Fix the parser", 3)],
        },
      },
      "grandchild",
    ],
    [
      {
        main,
        source: {
          session: modelSession("source", "fixture/model-b", {
            parentID: "main",
          }),
          messages: [user("own", "Fix the parser", 2)],
        },
        fork: {
          session: modelSession("fork", "fixture/model-c", {
            fork: {
              sessionID: "source",
              boundary: { type: "before", messageID: "msg_0" },
            },
          }),
          messages: [user("own", "Fix the parser", 3)],
        },
      },
      "fork",
    ],
    [
      {
        main,
        child,
        side: {
          session: modelSession("side", "fixture/model-b", {
            fork: {
              sessionID: "child",
              boundary: { type: "before", messageID: "msg_0" },
            },
          }),
          messages: [
            synthetic("notice", { notice: "side" }),
            user("own", "Fix the parser", 2),
          ],
        },
      },
      "side",
    ],
    [
      {
        empty: {
          session: modelSession("empty", "fixture/model-a"),
          messages: [],
        },
        command: {
          session: modelSession("command", "fixture/model-b", {
            parentID: "empty",
          }),
          messages: [user("own", "Fix the parser", 1)],
        },
      },
      "command",
    ],
    [
      {
        main,
        compacted: {
          session: modelSession("compacted", "fixture/model-b", {
            parentID: "main",
          }),
          messages: [compactedAt(10)],
        },
      },
      "compacted",
    ],
    [
      {
        main,
        auto: {
          session: modelSession("auto", "fixture/model-b", {
            parentID: "main",
          }),
          messages: [synthetic("auto", AUTOMATION)],
        },
      },
      "auto",
    ],
  ];
  for (const [sessions, id] of cases)
    expect(await runBoth(sessions, id)).toEqual([
      "fixture/model-a",
      "fixture/model-a",
    ]);
});
