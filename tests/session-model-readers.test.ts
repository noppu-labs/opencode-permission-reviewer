import { expect, test } from "bun:test";
import type {
  MessageListInput,
  SessionInfo,
  SessionMessageAssistant,
  SessionMessageInfo,
  SessionMessageSynthetic,
  SessionMessagesResponse,
  SessionMessageUser,
} from "@opencode/client";
import type { ClientResponse } from "../src/adapters/opencode/types.ts";
import { createV1SessionModelReader } from "../src/adapters/opencode/v1/session-model-reader.ts";
import { createV2SessionModelReader } from "../src/adapters/opencode/v2/session-model-reader.ts";
import { KnownStarts } from "../src/adapters/opencode/v2/session-start.ts";
import {
  mainSessionModel,
  type SessionModelReader,
} from "../src/modules/review/services/main-session-model.ts";
import { MockClient } from "./helpers.ts";
import { compactedAt, info, user } from "./v2-user-message-log-fixture.ts";

const signal: AbortSignal = new AbortController().signal;

function answer(
  providerID: string,
  id: string,
  created = 1,
  variant?: string,
): SessionMessageAssistant {
  return {
    type: "assistant",
    id: `answer_${created}`,
    agent: "build",
    time: { created },
    model: {
      providerID,
      id,
      ...(variant === undefined ? {} : { variant }),
    },
    content: [],
  };
}

function paginated(
  messages: SessionMessageInfo[],
): (input: MessageListInput) => SessionMessagesResponse {
  return (input: MessageListInput): SessionMessagesResponse => {
    const matching = input.type
      ? messages.filter(
          (message: SessionMessageInfo) => message.type === input.type,
        )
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

interface V2Call {
  input: unknown;
  options: { signal?: AbortSignal };
}

interface V2Calls {
  get: V2Call[];
  context: V2Call[];
  list: V2Call[];
}

interface V2Options {
  info?: (id: string) => SessionInfo | undefined;
  context?: (id: string) => SessionMessageInfo[];
  list?: (input: MessageListInput) => SessionMessagesResponse;
}

function v2(
  options: V2Options,
  starts = new KnownStarts(),
  readerSignal: AbortSignal = signal,
  earlierUserMessages?: (id: string) => Promise<boolean>,
): { reader: SessionModelReader; calls: V2Calls; starts: KnownStarts } {
  const calls: V2Calls = { get: [], context: [], list: [] };
  const getInfo = options.info ?? ((id: string): SessionInfo => info({ id }));
  const getContext = options.context ?? ((): SessionMessageInfo[] => []);
  const list = options.list;
  const message = list
    ? {
        list: async (
          input: MessageListInput,
          requestOptions: { signal?: AbortSignal } = {},
        ): Promise<SessionMessagesResponse> => {
          calls.list.push({ input, options: requestOptions });
          return list(input);
        },
      }
    : undefined;
  const client = {
    session: {
      get: async (
        input: { sessionID: string },
        requestOptions: { signal?: AbortSignal } = {},
      ): Promise<SessionInfo> => {
        calls.get.push({ input, options: requestOptions });
        const session = getInfo(input.sessionID);
        if (session === undefined) throw { _tag: "SessionNotFoundError" };
        return session;
      },
      context: async (
        input: { sessionID: string },
        requestOptions: { signal?: AbortSignal } = {},
      ): Promise<SessionMessageInfo[]> => {
        calls.context.push({ input, options: requestOptions });
        return getContext(input.sessionID);
      },
    },
    ...(message === undefined ? {} : { message }),
  };
  return {
    reader: createV2SessionModelReader(
      client,
      readerSignal,
      starts,
      earlierUserMessages,
    ),
    calls,
    starts,
  };
}

function bothStartedBy(
  messages: SessionMessageInfo[],
  session: Partial<SessionInfo> = {},
): { list: SessionModelReader; context: SessionModelReader } {
  const getInfo = (id: string): SessionInfo => info({ id, ...session });
  return {
    list: v2({
      info: getInfo,
      list: paginated(messages),
      context: () => messages,
    }).reader,
    context: v2({ info: getInfo, context: () => messages }).reader,
  };
}

function synthetic(
  id: string,
  metadata?: SessionMessageSynthetic["metadata"],
): SessionMessageInfo {
  return {
    type: "synthetic",
    id,
    text: "notice",
    time: { created: 1 },
    ...(metadata === undefined ? {} : { metadata }),
  };
}

test("V2 session reads parent and model from a session in another directory", async () => {
  const session = info({
    id: "ses_child",
    parentID: "ses_parent",
    model: { providerID: "openai", id: "gpt-6-luna", variant: "high" },
    location: { directory: "/elsewhere" },
  });
  const { reader } = v2({ info: () => session });
  expect(await reader.session("ses_child")).toEqual({
    parentID: "ses_parent",
    model: "openai/gpt-6-luna",
  });
});

test("V2 session without a model returns only its parent", async () => {
  const { reader } = v2({
    info: (id: string) =>
      info({
        id,
        parentID: "ses_parent",
      }),
  });
  expect(await reader.session("ses_child")).toEqual({
    parentID: "ses_parent",
  });
});

test("V2 newest answer reads the newest assistant model through message.list", async () => {
  const { reader, calls } = v2({
    list: paginated([answer("openai", "gpt-6-luna", 1, "high")]),
  });
  expect(await reader.newestAnswerModel("ses_main")).toBe("openai/gpt-6-luna");
  expect(calls.list.map((call) => call.input)).toEqual([
    {
      sessionID: "ses_main",
      type: "assistant",
      order: "desc",
      limit: 1,
    },
  ]);
});

test("V2 newest answer without message.list takes the last assistant model from context", async () => {
  const messages: SessionMessageInfo[] = [
    answer("openai", "old", 1),
    answer("anthropic", "claude-4", 2),
    {
      type: "compaction",
      id: "compact",
      status: "completed",
      reason: "auto",
      summary: "sum",
      time: { created: 3 },
      model: { providerID: "google", id: "compaction-model" },
    },
    user("own", "Fix the parser", 4),
  ];
  const { reader } = v2({ context: () => messages });
  expect(await reader.newestAnswerModel("ses_main")).toBe("anthropic/claude-4");
});

test("V2 startedBy returns user when the user wrote after an agent's message", async () => {
  const readers = bothStartedBy([
    user("agent", "Brief", 1, { sessionOrigin: { sessionID: "ses_sender" } }),
    user("own", "Fix the parser", 2),
  ]);
  expect(await readers.list.startedBy("ses_main")).toEqual({ by: "user" });
  expect(await readers.context.startedBy("ses_main")).toEqual({ by: "user" });
});

test("V2 startedBy follows the oldest sessionOrigin sender", async () => {
  const readers = bothStartedBy([
    user("first", "One", 1, { sessionOrigin: { sessionID: "ses_first" } }),
    user("second", "Two", 2, { sessionOrigin: { sessionID: "ses_second" } }),
  ]);
  expect(await readers.list.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_first",
  });
  expect(await readers.context.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_first",
  });
});

test("V2 startedBy ignores messages a fork inherited", async () => {
  const readers = bothStartedBy(
    [
      user("inherited", "Old instruction", 50),
      user("current", "Current instruction", 150, {
        sessionOrigin: { sessionID: "ses_sender" },
      }),
    ],
    {
      fork: {
        sessionID: "ses_parent",
        boundary: { type: "before", messageID: "msg_0" },
      },
      time: { created: 100, updated: 100 },
    },
  );
  expect(await readers.list.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });
  expect(await readers.context.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });
});

test("V2 startedBy returns unknown for automation, schedule, or a wrongly typed origin", async () => {
  const userCases: Array<SessionMessageUser["metadata"]> = [
    { automation: { id: "aut_1" } },
    { schedule: { id: "sch_1" } },
    { sessionOrigin: { sessionID: 7 } },
    { sessionOrigin: "ses_sender" },
  ];
  const cases: SessionMessageInfo[] = [
    ...userCases.map((metadata, index) =>
      user(`m${index}`, "Auto", 1, metadata),
    ),
    synthetic("auto", { source: "automation", automation: { id: "aut_1" } }),
    synthetic("plain"),
  ];
  for (const message of cases) {
    const readers = bothStartedBy([message]);
    expect(await readers.list.startedBy("ses_main")).toEqual({
      by: "unknown",
    });
    expect(await readers.context.startedBy("ses_main")).toEqual({
      by: "unknown",
    });
  }
});

test("V2 startedBy returns user after a compaction with an own message in the list or the log, else unknown", async () => {
  const list = v2({
    list: paginated([user("own", "Fix the parser", 1), compactedAt(10)]),
    context: () => [compactedAt(10)],
  }).reader;
  expect(await list.startedBy("ses_main")).toEqual({ by: "user" });
  const withLog = v2(
    { context: () => [compactedAt(10)] },
    new KnownStarts(),
    signal,
    async () => true,
  ).reader;
  expect(await withLog.startedBy("ses_main")).toEqual({ by: "user" });
  const withoutLog = v2({ context: () => [compactedAt(10)] }).reader;
  expect(await withoutLog.startedBy("ses_main")).toEqual({ by: "unknown" });
});

test("V2 startedBy: a failing context read rejects on the listed path", async () => {
  const fail = (): SessionMessageInfo[] => {
    throw new Error("context read failed");
  };
  for (const messages of [
    [],
    [user("origin", "Open", 1, { sessionOrigin: { sessionID: "ses_sender" } })],
  ]) {
    const reader = v2({
      list: paginated(messages),
      context: fail,
    }).reader;
    await expect(reader.startedBy("ses_main")).rejects.toThrow(
      "context read failed",
    );
  }
});

test("V2 startedBy remembers a sender after a compaction hides it, and does not remember unknown", async () => {
  const sessionStarts = new KnownStarts();
  const sessionFirst = v2(
    {
      context: () => [
        user("m", "Open", 1, { sessionOrigin: { sessionID: "ses_sender" } }),
      ],
    },
    sessionStarts,
  );
  expect(await sessionFirst.reader.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });
  const sessionAfter = v2({ context: () => [compactedAt(10)] }, sessionStarts);
  expect(await sessionAfter.reader.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });

  const unknownStarts = new KnownStarts();
  const unknownFirst = v2(
    {
      context: () => [user("m", "Run", 1, { automation: { id: "aut_1" } })],
    },
    unknownStarts,
  );
  expect(await unknownFirst.reader.startedBy("ses_main")).toEqual({
    by: "unknown",
  });
  const unknownAfter = v2({ context: () => [compactedAt(10)] }, unknownStarts);
  expect(await unknownAfter.reader.startedBy("ses_main")).toEqual({
    by: "unknown",
  });
});

test("V2 startedBy removes a remembered start when the user writes", async () => {
  const starts = new KnownStarts();
  const first = v2(
    {
      context: () => [
        user("m", "Open", 1, { sessionOrigin: { sessionID: "ses_sender" } }),
      ],
    },
    starts,
  );
  expect(await first.reader.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });
  const own = v2({ context: () => [user("own", "Fix the parser", 2)] }, starts);
  expect(await own.reader.startedBy("ses_main")).toEqual({ by: "user" });
  const after = v2({ context: () => [compactedAt(10)] }, starts);
  expect(await after.reader.startedBy("ses_main")).toEqual({ by: "unknown" });
});

test("V2 startedBy remembers 256 starts and drops the oldest for the 257th", async () => {
  const starts = new KnownStarts();
  const remember = v2(
    {
      info: (id: string) => info({ id }),
      context: (id: string) => [
        user(`m_${id}`, "Open", 1, {
          sessionOrigin: { sessionID: "ses_sender" },
        }),
      ],
    },
    starts,
  );
  for (let index = 0; index < 257; index += 1)
    expect(await remember.reader.startedBy(`ses_${index}`)).toEqual({
      by: "session",
      sessionID: "ses_sender",
    });
  const after = v2(
    {
      info: (id: string) => info({ id }),
      context: () => [compactedAt(10)],
    },
    starts,
  );
  expect(await after.reader.startedBy("ses_0")).toEqual({ by: "unknown" });
  expect(await after.reader.startedBy("ses_1")).toEqual({
    by: "session",
    sessionID: "ses_sender",
  });
});

test("V2 startedBy looks at the newest page for the user's own message when the context gives no reason", async () => {
  const messages: SessionMessageInfo[] = Array.from(
    { length: 24 },
    (_, index) =>
      user(`auto${index}`, "Auto", index + 1, {
        automation: { id: `aut_${index}` },
      }),
  );
  messages.push(user("own", "Fix the parser", 25));
  const { reader, calls } = v2({
    list: paginated(messages),
    context: () => [
      synthetic("auto", { source: "automation", automation: { id: "aut_1" } }),
    ],
  });
  expect(await reader.startedBy("ses_main")).toEqual({ by: "user" });
  expect(calls.list.map((call) => call.input)).toEqual([
    {
      sessionID: "ses_main",
      type: "user",
      order: "asc",
      limit: 20,
    },
    {
      sessionID: "ses_main",
      type: "user",
      order: "desc",
      limit: 20,
    },
  ]);
});

test("V2 startedBy uses the oldest origin when the newest page has no own message", async () => {
  const messages: SessionMessageInfo[] = [
    user("origin", "Open", 1, { sessionOrigin: { sessionID: "ses_origin" } }),
    ...Array.from({ length: 24 }, (_, index) =>
      user(`auto${index}`, "Auto", index + 2, {
        automation: { id: `aut_${index}` },
      }),
    ),
  ];
  const { reader } = v2({ list: paginated(messages) });
  expect(await reader.startedBy("ses_main")).toEqual({
    by: "session",
    sessionID: "ses_origin",
  });
});

test("V2 reader passes its signal to every host call", async () => {
  const controller = new AbortController();
  const messages: SessionMessageInfo[] = [
    user("own", "Fix the parser", 1),
    answer("openai", "gpt-6-luna", 2),
  ];
  const listed = v2(
    { list: paginated(messages) },
    new KnownStarts(),
    controller.signal,
  );
  await listed.reader.session("ses_main");
  await listed.reader.newestAnswerModel("ses_main");
  await listed.reader.startedBy("ses_main");
  const context = v2(
    { context: () => messages },
    new KnownStarts(),
    controller.signal,
  );
  await context.reader.newestAnswerModel("ses_main");
  await context.reader.startedBy("ses_main");
  expect(listed.calls.get).toHaveLength(1);
  expect(listed.calls.list).toHaveLength(2);
  expect(context.calls.context).toHaveLength(1);
  const calls = [
    ...listed.calls.get,
    ...listed.calls.list,
    ...context.calls.context,
  ];
  for (const call of calls) {
    expect(Object.keys(call.options)).toEqual(["signal"]);
    expect(call.options.signal).toBe(controller.signal);
  }
});

test("V2 reader reads a session once while session and startedBy need it", async () => {
  const { reader, calls } = v2({
    info: (id: string) => info({ id }),
    context: () => [user("own", "Fix the parser", 1)],
  });
  expect(await reader.session("ses_main")).toEqual({});
  expect(await reader.startedBy("ses_main")).toEqual({ by: "user" });
  expect(calls.get).toHaveLength(1);
});

test("V2 reader reads the context once for startedBy and newestAnswerModel", async () => {
  const messages: SessionMessageInfo[] = [user("own", "Fix the parser", 1)];
  const { reader, calls } = v2({ context: () => messages });
  expect(await reader.startedBy("ses_main")).toEqual({ by: "user" });
  expect(await reader.newestAnswerModel("ses_main")).toBeUndefined();
  expect(calls.context).toHaveLength(1);
});

test("V1 session reads parent and model from a payload in another directory", async () => {
  const client = new MockClient();
  client.session.get = async (): Promise<ClientResponse<unknown>> => ({
    data: {
      id: "ses_child",
      parentID: "ses_parent",
      model: { providerID: "openai", id: "gpt-6-luna", variant: "high" },
      location: { directory: "/elsewhere" },
    },
  });
  const reader = createV1SessionModelReader(client, "/workspace", signal);
  expect(await reader.session("ses_child")).toEqual({
    parentID: "ses_parent",
    model: "openai/gpt-6-luna",
  });
});

test("V1 session without session.get gives undefined", async () => {
  const client = new MockClient();
  const reader = createV1SessionModelReader(client, "/workspace", signal);
  expect(client.session.get).toBeUndefined();
  expect(await reader.session("ses_child")).toBeUndefined();
});

test("V1 session payload without model keeps its parent", async () => {
  const client = new MockClient();
  client.session.get = async (): Promise<ClientResponse<unknown>> => ({
    data: { id: "ses_child", parentID: "ses_parent" },
  });
  const reader = createV1SessionModelReader(client, "/workspace", signal);
  expect(await reader.session("ses_child")).toEqual({
    parentID: "ses_parent",
  });
});

test("V1 session ignores a wrong-shaped model", async () => {
  const client = new MockClient();
  client.session.get = async (): Promise<ClientResponse<unknown>> => ({
    data: {
      id: "ses_child",
      parentID: "ses_parent",
      model: { providerID: "openai", id: 7 },
    },
  });
  const reader = createV1SessionModelReader(client, "/workspace", signal);
  expect(await reader.session("ses_child")).toEqual({
    parentID: "ses_parent",
  });
});

test("V1 newest answer takes the model of the last assistant message", async () => {
  const client = new MockClient();
  client.messagesImpl = async (): Promise<ClientResponse<unknown>> => ({
    data: [
      { info: { id: "m1", role: "user" }, parts: [] },
      {
        info: {
          id: "m2",
          role: "assistant",
          providerID: "openai",
          modelID: "old",
        },
        parts: [],
      },
      {
        info: {
          id: "m3",
          role: "assistant",
          providerID: "anthropic",
          modelID: "claude-4",
        },
        parts: [],
      },
      { info: { id: "m4", role: "user" }, parts: [] },
    ],
  });
  const reader = createV1SessionModelReader(client, "/workspace", signal);
  expect(await reader.newestAnswerModel("ses_main")).toBe("anthropic/claude-4");
});

test("V1 startedBy without a stored agent is user and reads no messages", async () => {
  const client = new MockClient();
  const reader = createV1SessionModelReader(client, "/workspace", signal);
  expect(await reader.startedBy("ses_main")).toEqual({ by: "user" });
  expect(client.messageQueries).toEqual([]);
});

test("V1 reader passes its directory and signal to session.get and session.messages", async () => {
  const controller = new AbortController();
  const client = new MockClient();
  const getOptions: unknown[] = [];
  client.session.get = async (
    options: unknown,
  ): Promise<ClientResponse<unknown>> => {
    getOptions.push(options);
    return { data: { id: "ses_child" } };
  };
  client.messagesImpl = async (): Promise<ClientResponse<unknown>> => ({
    data: [],
  });
  const reader = createV1SessionModelReader(
    client,
    "/workspace",
    controller.signal,
  );
  await reader.session("ses_child");
  await reader.newestAnswerModel("ses_child");
  expect(getOptions).toHaveLength(1);
  expect(getOptions[0]).toMatchObject({
    path: { id: "ses_child" },
    query: { directory: "/workspace" },
  });
  expect((getOptions[0] as { query?: unknown }).query).toEqual({
    directory: "/workspace",
  });
  expect((getOptions[0] as { signal?: AbortSignal }).signal).toBe(
    controller.signal,
  );
  expect(client.messageQueries).toHaveLength(1);
  expect(client.messageQueries[0]).toMatchObject({
    path: { id: "ses_child" },
    query: { directory: "/workspace", limit: 50 },
  });
  expect((client.messageQueries[0] as { query?: unknown }).query).toEqual({
    directory: "/workspace",
    limit: 50,
  });
  expect((client.messageQueries[0] as { signal?: AbortSignal }).signal).toBe(
    controller.signal,
  );
});

test("V2 mainSessionModel follows a model switch between lookups, each with a new reader", async () => {
  const starts = new KnownStarts();
  let stored: NonNullable<SessionInfo["model"]> = {
    providerID: "openai",
    id: "model-a",
  };
  let answerModel: NonNullable<SessionInfo["model"]> = {
    providerID: "anthropic",
    id: "model-a",
  };
  const getInfo = (id: string): SessionInfo =>
    info({
      id,
      ...(id === "ses_stored" ? { model: stored } : {}),
    });
  const list = (input: MessageListInput): SessionMessagesResponse => {
    if (input.type === "assistant")
      return {
        data: [answer(answerModel.providerID, answerModel.id)],
        cursor: {},
      };
    return {
      data: [user("own", "Fix the parser", 1)],
      cursor: {},
    };
  };
  const lookup = (sessionID: string): Promise<string | undefined> =>
    mainSessionModel(v2({ info: getInfo, list }, starts).reader, sessionID);
  expect(await lookup("ses_stored")).toBe("openai/model-a");
  expect(await lookup("ses_answer")).toBe("anthropic/model-a");
  stored = { providerID: "openai", id: "model-b" };
  answerModel = { providerID: "anthropic", id: "model-b" };
  expect(await lookup("ses_stored")).toBe("openai/model-b");
  expect(await lookup("ses_answer")).toBe("anthropic/model-b");
});

test("V1 mainSessionModel follows a model switch between lookups, each with a new reader", async () => {
  let stored: NonNullable<SessionInfo["model"]> = {
    providerID: "openai",
    id: "model-a",
  };
  let answerModel: NonNullable<SessionInfo["model"]> = {
    providerID: "anthropic",
    id: "model-a",
  };
  const client = new MockClient();
  client.session.get = async (
    options: unknown,
  ): Promise<ClientResponse<unknown>> => {
    const id = (options as { path: { id: string } }).path.id;
    return {
      data: { id, ...(id === "ses_stored" ? { model: stored } : {}) },
    };
  };
  client.messagesImpl = async (
    options: unknown,
  ): Promise<ClientResponse<unknown>> => {
    const id = (options as { path: { id: string } }).path.id;
    if (id !== "ses_answer") return { data: [] };
    return {
      data: [
        {
          info: {
            id: "m1",
            role: "assistant",
            providerID: answerModel.providerID,
            modelID: answerModel.id,
          },
          parts: [],
        },
      ],
    };
  };
  const lookup = (sessionID: string): Promise<string | undefined> =>
    mainSessionModel(
      createV1SessionModelReader(client, "/workspace", signal),
      sessionID,
    );
  expect(await lookup("ses_stored")).toBe("openai/model-a");
  expect(await lookup("ses_answer")).toBe("anthropic/model-a");
  stored = { providerID: "openai", id: "model-b" };
  answerModel = { providerID: "anthropic", id: "model-b" };
  expect(await lookup("ses_stored")).toBe("openai/model-b");
  expect(await lookup("ses_answer")).toBe("anthropic/model-b");
});
