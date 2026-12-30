import { expect, test } from "bun:test";
import type { ContextMessages } from "../src/adapters/opencode/v2/host-api.ts";
import {
  type LogStorage,
  UserMessageLog,
} from "../src/adapters/opencode/v2/user-message-log.ts";
import { cleanUpV2ReviewFixtures } from "./v2-review-fixture.ts";
import { A, B, createdModel, v2Harness } from "./v2-session-model-fixture.ts";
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
