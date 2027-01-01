import { expect, test } from "bun:test";
import type { ContextMessages } from "../src/adapters/opencode/v2/host-api.ts";
import {
  type LogStorage,
  UserMessageLog,
} from "../src/adapters/opencode/v2/user-message-log.ts";
import { cleanUpV2ReviewFixtures } from "./v2-review-fixture.ts";
import {
  A,
  B,
  createdModel,
  UNKNOWN,
  v2Harness,
} from "./v2-session-model-fixture.ts";
import {
  compactedAt,
  info,
  type Json,
  user,
} from "./v2-user-message-log-fixture.ts";

cleanUpV2ReviewFixtures();

test("a V2 server fork of a subagent on B under a main session on A is reviewed by A", async () => {
  const harness = v2Harness({
    sessions: {
      ses_main: { model: A },
      ses_child: { model: B, parentID: "ses_main" },
      ses_fork: { model: B, fork: "ses_child" },
    },
  });
  harness.contexts.ses_fork = [user("fork_own", "Fix the parser", 150)];
  const result = await harness.start({
    request: { sessionID: "ses_fork" },
  });
  expect(result.kind).toBe("allow");
  expect(createdModel(harness.created[0] ?? {})).toBe(A);
  expect(harness.audits[0]?.reviewerModel).toBe(A);
});

test("a V2 server review in a session in which nothing ran asks without calling a model", async () => {
  const harness = v2Harness({ sessions: { ses_main: { model: A } } });
  harness.contexts.ses_main = [];
  const result = await harness.start();
  expect(result).toMatchObject({ kind: "escalate", reason: UNKNOWN });
  expect(harness.created).toHaveLength(0);
  expect(harness.prompts).toHaveLength(0);
  expect(harness.audits[0]).not.toHaveProperty("reviewerModel");
});

test("a V2 server child with an own message under a session in which nothing ran uses the parent's model", async () => {
  const harness = v2Harness({
    sessions: {
      ses_parent: { model: A },
      ses_child: { model: B, parentID: "ses_parent" },
    },
  });
  harness.contexts.ses_parent = [];
  harness.contexts.ses_child = [user("child_own", "Fix the parser", 1)];
  const result = await harness.start({
    request: { sessionID: "ses_child" },
  });
  expect(result.kind).toBe("allow");
  expect(createdModel(harness.created[0] ?? {})).toBe(A);
  expect(harness.audits[0]?.reviewerModel).toBe(A);
});

test("a V2 server child prompted by another session uses the model both ways agree on", async () => {
  const harness = v2Harness({
    sessions: {
      ses_parent: { model: A },
      ses_child: { model: B, parentID: "ses_parent" },
      ses_sender: { model: A },
    },
  });
  harness.contexts.ses_parent = [user("own", "Fix the parser", 1)];
  harness.contexts.ses_child = [
    user("origin", "Open", 1, {
      sessionOrigin: { sessionID: "ses_sender" },
    }),
  ];
  harness.contexts.ses_sender = [user("own", "Fix the parser", 1)];
  const result = await harness.start({
    request: { sessionID: "ses_child" },
  });
  expect(result.kind).toBe("allow");
  expect(createdModel(harness.created[0] ?? {})).toBe(A);
  expect(harness.audits[0]?.reviewerModel).toBe(A);
});

test("a V2 server child prompted by another session asks without a model when the models differ", async () => {
  const harness = v2Harness({
    sessions: {
      ses_parent: { model: A },
      ses_child: { model: B, parentID: "ses_parent" },
      ses_sender: { model: B },
    },
  });
  harness.contexts.ses_parent = [user("own", "Fix the parser", 1)];
  harness.contexts.ses_child = [
    user("origin", "Open", 1, {
      sessionOrigin: { sessionID: "ses_sender" },
    }),
  ];
  harness.contexts.ses_sender = [user("own", "Fix the parser", 1)];
  const result = await harness.start({
    request: { sessionID: "ses_child" },
  });
  expect(result).toMatchObject({ kind: "escalate", reason: UNKNOWN });
  expect(harness.created).toHaveLength(0);
  expect(harness.prompts).toHaveLength(0);
});

test("a V2 server fork of a child whose parent is empty uses the source's first message", async () => {
  const harness = v2Harness({
    sessions: {
      ses_parent: { model: A },
      ses_source: { model: B, parentID: "ses_parent" },
      ses_fork: { model: B, fork: "ses_source" },
    },
  });
  harness.contexts.ses_parent = [];
  harness.contexts.ses_source = [user("source_own", "Fix the parser", 1)];
  harness.contexts.ses_fork = [user("fork_own", "Fix the parser", 150)];
  const result = await harness.start({
    request: { sessionID: "ses_fork" },
  });
  expect(result.kind).toBe("allow");
  expect(createdModel(harness.created[0] ?? {})).toBe(A);
  expect(harness.audits[0]?.reviewerModel).toBe(A);
});

test("a V2 server followed model whose ID starts with a slash is asked and recorded in the audit", async () => {
  const model = "llamacpp//models/q.gguf";
  const harness = v2Harness({
    sessions: { ses_main: { model } },
    specs: [
      {
        model,
        context: 200_000,
        tools: true,
        variants: ["low", "high", "max"],
      },
    ],
  });
  const result = await harness.start();
  expect(result.kind).toBe("allow");
  expect(harness.created[0]?.model).toEqual({
    providerID: "llamacpp",
    id: "/models/q.gguf",
  });
  expect(harness.audits[0]?.reviewerModel).toBe(model);
});

test("a V2 review in folder two uses the log row that folder one wrote for the starter", async () => {
  const folderOne = "/workspace/first";
  const folderTwo = "/workspace/other";
  const data = new Map<string, Json>();
  const storage: LogStorage = {
    get: async (key: string): Promise<Json | undefined> => data.get(key),
    set: async (key: string, value: Json): Promise<void> => {
      data.set(key, value);
    },
    remove: async (key: string): Promise<void> => {
      data.delete(key);
    },
  };
  const starter = info({
    id: "ses_starter",
    location: { directory: folderOne },
  });
  const folderOneLog = new UserMessageLog({
    storage,
    directory: folderOne,
    session: async (id: string) => {
      if (id !== "ses_starter") throw new Error("unexpected session");
      return starter;
    },
    context: async (): Promise<ContextMessages> => [
      user("m1", "Fix the parser", 1),
      compactedAt(10),
    ],
    log: () => {},
  });
  await folderOneLog.read("ses_starter");

  const harness = v2Harness({
    directory: folderTwo,
    sessions: {
      ses_starter: { model: A, directory: folderOne },
      ses_child: { model: B, directory: folderTwo },
    },
  });
  harness.contexts.ses_starter = [compactedAt(10)];
  harness.contexts.ses_child = [
    user("origin", "Open", 1, { sessionOrigin: { sessionID: "ses_starter" } }),
  ];
  const folderTwoLog = new UserMessageLog({
    storage,
    directory: folderTwo,
    session: async (id: string) =>
      info({ id, location: { directory: folderTwo } }),
    context: async (id: string): Promise<ContextMessages> =>
      (harness.contexts[id] ?? harness.mainContext) as ContextMessages,
    log: () => {},
  });
  harness.userMessages = folderTwoLog;
  const result = await harness.start({
    request: { sessionID: "ses_child" },
  });
  expect(result.kind).toBe("allow");
  expect(createdModel(harness.created[0] ?? {})).toBe(A);
  expect(harness.audits[0]?.reviewerModel).toBe(A);
});
