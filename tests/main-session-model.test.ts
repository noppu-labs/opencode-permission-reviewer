import { expect, test } from "bun:test";
import { resolveConfig } from "../src/modules/config/services/config.ts";
import {
  isProviderModelId,
  isReviewerModel,
} from "../src/modules/config/services/reviewer-model.ts";
import {
  mainSessionModel,
  type SessionModelReader,
  type SessionRef,
  type SessionStart,
} from "../src/modules/review/services/main-session-model.ts";

interface Entry extends SessionRef {
  answer?: string;
  start?: SessionStart;
  fails?: boolean;
}

interface Fake {
  reader: SessionModelReader;
  reads: string[];
  starts: string[];
}

function fake(
  entries: Record<string, Entry>,
  overrides: Partial<SessionModelReader> = {},
): Fake {
  const reads: string[] = [];
  const starts: string[] = [];
  const reader: SessionModelReader = {
    async session(id: string): Promise<SessionRef | undefined> {
      reads.push(id);
      const entry = entries[id];
      if (entry === undefined) return undefined;
      if (entry.fails === true) throw new Error("session read failed");
      return {
        ...(entry.parentID === undefined ? {} : { parentID: entry.parentID }),
        ...(entry.model === undefined ? {} : { model: entry.model }),
        ...(entry.fork === undefined ? {} : { fork: entry.fork }),
      };
    },
    async newestAnswerModel(id: string): Promise<string | undefined> {
      return entries[id]?.answer;
    },
    async startedBy(id: string): Promise<SessionStart> {
      starts.push(id);
      return entries[id]?.start ?? { by: "user" };
    },
    ...overrides,
  };
  return { reader, reads, starts };
}

test("the main session's stored model is its model", async () => {
  const { reader } = fake({
    main: { model: "openai/gpt-6-luna", answer: "anthropic/other" },
  });
  expect(await mainSessionModel(reader, "main")).toBe("openai/gpt-6-luna");
});

test("a main session without a stored model uses its newest answer's model", async () => {
  const { reader } = fake({
    main: { answer: "openai/gpt-6-luna" },
  });
  expect(await mainSessionModel(reader, "main")).toBe("openai/gpt-6-luna");
});

test("a main session with no model anywhere gives undefined", async () => {
  const { reader } = fake({ main: {} });
  expect(await mainSessionModel(reader, "main")).toBeUndefined();
});

test("a stored nonsense model counts as none, and so does a nonsense newest answer", async () => {
  const { reader } = fake({
    stored: { model: "nonsense", answer: "openai/gpt-6-luna" },
    answer: { answer: "nonsense" },
  });
  expect(await mainSessionModel(reader, "stored")).toBe("openai/gpt-6-luna");
  expect(await mainSessionModel(reader, "answer")).toBeUndefined();
});

test("a subagent on another model one level down gets the main session's model", async () => {
  const { reader } = fake({
    main: { model: "openai/gpt-6-luna" },
    child: { parentID: "main", model: "anthropic/child" },
  });
  expect(await mainSessionModel(reader, "child")).toBe("openai/gpt-6-luna");
});

test("a subagent on another model two levels down gets the main session's model", async () => {
  const { reader } = fake({
    main: { model: "openai/gpt-6-luna" },
    child: { parentID: "main", model: "anthropic/child" },
    grandchild: { parentID: "child", model: "google/grandchild" },
  });
  expect(await mainSessionModel(reader, "grandchild")).toBe(
    "openai/gpt-6-luna",
  );
});

test("a session started by another session gets the sender's model", async () => {
  const { reader } = fake({
    sender: { model: "openai/gpt-6-luna" },
    agent: {
      model: "anthropic/agent",
      start: { by: "session", sessionID: "sender" },
    },
  });
  expect(await mainSessionModel(reader, "agent")).toBe("openai/gpt-6-luna");
});

test("a session started by a chain of two sessions gets the sender's sender's model", async () => {
  const { reader } = fake({
    main: { model: "openai/gpt-6-luna" },
    middle: {
      model: "anthropic/middle",
      start: { by: "session", sessionID: "main" },
    },
    leaf: {
      model: "google/leaf",
      start: { by: "session", sessionID: "middle" },
    },
  });
  expect(await mainSessionModel(reader, "leaf")).toBe("openai/gpt-6-luna");
});

test("a subagent of an agent-started session gets the main session's model", async () => {
  const { reader } = fake({
    main: { model: "openai/gpt-6-luna" },
    sender: {
      model: "anthropic/sender",
      start: { by: "session", sessionID: "main" },
    },
    child: { parentID: "sender", model: "google/child" },
  });
  expect(await mainSessionModel(reader, "child")).toBe("openai/gpt-6-luna");
});

test("once startedBy says user the session's own model counts", async () => {
  const { reader } = fake({
    main: { start: { by: "user" }, answer: "openai/gpt-6-luna" },
  });
  expect(await mainSessionModel(reader, "main")).toBe("openai/gpt-6-luna");
});

test("a loop over parents gives undefined without reading a session twice", async () => {
  const { reader, reads } = fake({
    a: { parentID: "b", model: "one/a" },
    b: { parentID: "a", model: "two/b" },
  });
  expect(await mainSessionModel(reader, "a")).toBeUndefined();
  expect(reads).toEqual(["a", "b"]);
});

test("a loop over senders gives undefined without reading a session twice", async () => {
  const { reader, reads } = fake({
    a: { model: "one/a", start: { by: "session", sessionID: "b" } },
    b: { model: "two/b", start: { by: "session", sessionID: "a" } },
  });
  expect(await mainSessionModel(reader, "a")).toBeUndefined();
  expect(reads).toEqual(["a", "b"]);
});

test("a deleted parent gives undefined", async () => {
  const { reader } = fake({
    child: { parentID: "gone", model: "anthropic/child" },
  });
  expect(await mainSessionModel(reader, "child")).toBeUndefined();
});

test("an unknown start gives undefined", async () => {
  const { reader } = fake({
    main: { model: "openai/gpt-6-luna", start: { by: "unknown" } },
  });
  expect(await mainSessionModel(reader, "main")).toBeUndefined();
});

test("a session whose start is nobody gives no model", async () => {
  const { reader } = fake({
    main: {
      model: "openai/gpt-6-luna",
      answer: "anthropic/other",
      start: { by: "nobody" },
    },
  });
  expect(await mainSessionModel(reader, "main")).toBeUndefined();
});

test("a sender whose start is nobody gives no model", async () => {
  const { reader } = fake({
    agent: {
      model: "anthropic/agent",
      start: { by: "session", sessionID: "sender" },
    },
    sender: { model: "openai/sender", start: { by: "nobody" } },
  });
  expect(await mainSessionModel(reader, "agent")).toBeUndefined();
});

test("a child with the user's own message gives an empty parent's model", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "nobody" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "user" },
    },
  });
  expect(await mainSessionModel(reader, "child")).toBe("openai/parent");
});

test("a child's user message lets an empty parent follow its fork source", async () => {
  const { reader } = fake({
    upstream: { model: "openai/upstream", start: { by: "user" } },
    source: { parentID: "upstream", model: "anthropic/source" },
    parent: { model: "google/parent", fork: "source", start: { by: "nobody" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "user" },
    },
  });
  expect(await mainSessionModel(reader, "child")).toBe("openai/upstream");
});

test("a child started by another session follows the sender from an empty parent", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "nobody" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "session", sessionID: "sender" },
    },
    sender: { parentID: "root", model: "anthropic/sender" },
    root: { model: "google/root", start: { by: "user" } },
  });
  expect(await mainSessionModel(reader, "child")).toBe("google/root");
});

test.each([
  ["nobody", { by: "nobody" }],
  ["unknown", { by: "unknown" }],
] as const)(
  "a child whose start is %s gives an empty parent no model",
  async (_name, start) => {
    const { reader } = fake({
      parent: { model: "openai/parent", start: { by: "nobody" } },
      child: { parentID: "parent", model: "anthropic/child", start },
    });
    expect(await mainSessionModel(reader, "child")).toBeUndefined();
  },
);

test("a parent whose start is unknown gives no model although the child wrote", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "unknown" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "user" },
    },
  });
  expect(await mainSessionModel(reader, "child")).toBeUndefined();
});

test("a grandchild with a ran child and an empty parent follows the child's first message", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "nobody" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "user" },
    },
    grandchild: {
      parentID: "child",
      model: "google/grandchild",
      start: { by: "unknown" },
    },
  });
  expect(await mainSessionModel(reader, "grandchild")).toBe("openai/parent");
});

test("a parent with a user message uses its model and asks who started the child", async () => {
  const { reader, starts } = fake({
    parent: { model: "openai/parent", start: { by: "user" } },
    child: { parentID: "parent", model: "anthropic/child" },
  });
  expect(await mainSessionModel(reader, "child")).toBe("openai/parent");
  expect(starts).toEqual(["child", "parent"]);
});

test("a child prompted by another session uses the model both ways agree on", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "user" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "session", sessionID: "sender" },
    },
    sender: { model: "openai/parent", start: { by: "user" } },
  });
  expect(await mainSessionModel(reader, "child")).toBe("openai/parent");
});

test("a child prompted by another session gives no model when the two models differ", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "user" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "session", sessionID: "sender" },
    },
    sender: { model: "google/other", start: { by: "user" } },
  });
  expect(await mainSessionModel(reader, "child")).toBeUndefined();
});

test("a child prompted by another session gives no model when the parent's model is not known", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "unknown" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "session", sessionID: "sender" },
    },
    sender: { model: "openai/parent", start: { by: "user" } },
  });
  expect(await mainSessionModel(reader, "child")).toBeUndefined();
});

test("a child prompted by another session gives no model when the sender's model is not known", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "user" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "session", sessionID: "sender" },
    },
    sender: { model: "openai/parent", start: { by: "unknown" } },
  });
  expect(await mainSessionModel(reader, "child")).toBeUndefined();
});

test("a child prompted by a deleted sender gives no model", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "user" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "session", sessionID: "gone" },
    },
  });
  expect(await mainSessionModel(reader, "child")).toBeUndefined();
});

test("a child prompted by its own parent uses the parent's model and walks it once", async () => {
  const { reader, starts, reads } = fake({
    parent: { model: "openai/parent", start: { by: "user" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "session", sessionID: "parent" },
    },
  });
  expect(await mainSessionModel(reader, "child")).toBe("openai/parent");
  expect(starts).toEqual(["child", "parent"]);
  expect(reads).toEqual(["child", "parent"]);
});

test("a sender that is a subagent of the parent's main session gives that model", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "user" } },
    sender: {
      parentID: "parent",
      model: "anthropic/sender",
      start: { by: "user" },
    },
    child: {
      parentID: "parent",
      model: "google/child",
      start: { by: "session", sessionID: "sender" },
    },
  });
  expect(await mainSessionModel(reader, "child")).toBe("openai/parent");
});

test("an ordinary subagent of a child prompted by another session gives no model when the models differ", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "user" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "session", sessionID: "sender" },
    },
    sender: { model: "google/other", start: { by: "user" } },
    grandchild: {
      parentID: "child",
      model: "other/grandchild",
      start: { by: "user" },
    },
  });
  expect(await mainSessionModel(reader, "grandchild")).toBeUndefined();
});

test("a fork of a child prompted by another session gives no model when the models differ", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "user" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "session", sessionID: "sender" },
    },
    sender: { model: "google/other", start: { by: "user" } },
    fork: { fork: "child", model: "other/fork", start: { by: "user" } },
  });
  expect(await mainSessionModel(reader, "fork")).toBeUndefined();
});

test("a child of a session in which nothing ran prompted by another session follows the sender", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "nobody" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "session", sessionID: "sender" },
    },
    sender: { model: "google/sender", start: { by: "user" } },
  });
  expect(await mainSessionModel(reader, "child")).toBe("google/sender");
});

test("a sender whose way leads back to the child gives no model", async () => {
  const { reader } = fake({
    parent: { model: "openai/parent", start: { by: "user" } },
    child: {
      parentID: "parent",
      model: "anthropic/child",
      start: { by: "session", sessionID: "sender" },
    },
    sender: {
      parentID: "child",
      model: "google/sender",
      start: { by: "user" },
    },
  });
  expect(await mainSessionModel(reader, "child")).toBeUndefined();
});

function senderLimitEntries(
  parentDepth: number,
  senderDepth: number,
): Record<string, Entry> {
  const entries: Record<string, Entry> = {
    child: {
      parentID: "p0",
      model: "child/x",
      start: { by: "session", sessionID: "s0" },
    },
  };
  for (let level = 0; level < parentDepth; level += 1)
    entries[`p${level}`] = {
      parentID: `p${level + 1}`,
      model: `parent/${level}`,
    };
  entries[`p${parentDepth}`] = { model: "openai/shared" };
  for (let level = 0; level < senderDepth; level += 1)
    entries[`s${level}`] = {
      parentID: `s${level + 1}`,
      model: `sender/${level}`,
    };
  entries[`s${senderDepth}`] = { model: "openai/shared" };
  return entries;
}

test("the shared step counter allows eight edges across both ways", async () => {
  const { reader } = fake(senderLimitEntries(3, 3));
  expect(await mainSessionModel(reader, "child")).toBe("openai/shared");
});

test("the shared step counter refuses nine edges across both ways", async () => {
  const { reader } = fake(senderLimitEntries(4, 3));
  expect(await mainSessionModel(reader, "child")).toBeUndefined();
});

test("a fork of an ordinary source whose start is nobody keeps its own model", async () => {
  const { reader, starts } = fake({
    source: { model: "anthropic/source", start: { by: "nobody" } },
    fork: { model: "google/fork", fork: "source", start: { by: "user" } },
  });
  expect(await mainSessionModel(reader, "fork")).toBe("google/fork");
  expect(starts).toEqual(["fork"]);
});

test("eight levels up finds the main session's model", async () => {
  const entries: Record<string, Entry> = {};
  for (let level = 0; level < 8; level += 1)
    entries[`s${level}`] = {
      parentID: `s${level + 1}`,
      model: `other/level${level}`,
    };
  entries.s8 = { model: "openai/gpt-6-luna" };
  const { reader } = fake(entries);
  expect(await mainSessionModel(reader, "s0")).toBe("openai/gpt-6-luna");
});

test("nine levels up gives undefined", async () => {
  const entries: Record<string, Entry> = {};
  for (let level = 0; level < 9; level += 1)
    entries[`s${level}`] = {
      parentID: `s${level + 1}`,
      model: `other/level${level}`,
    };
  entries.s9 = { model: "openai/gpt-6-luna" };
  const { reader } = fake(entries);
  expect(await mainSessionModel(reader, "s0")).toBeUndefined();
});

test("a throwing session, newest answer, or start reader gives undefined without throwing", async () => {
  const failing = (): Promise<never> => {
    throw new Error("reader failed");
  };
  const session = fake(
    { main: { model: "openai/gpt-6-luna" } },
    { session: failing },
  );
  const newest = fake(
    { main: { answer: "openai/gpt-6-luna" } },
    { newestAnswerModel: failing },
  );
  const start = fake(
    { main: { model: "openai/gpt-6-luna" } },
    { startedBy: failing },
  );
  await expect(
    mainSessionModel(session.reader, "main"),
  ).resolves.toBeUndefined();
  await expect(
    mainSessionModel(newest.reader, "main"),
  ).resolves.toBeUndefined();
  await expect(mainSessionModel(start.reader, "main")).resolves.toBeUndefined();
});

test("a fork of a subagent follows the source's parent", async () => {
  const { reader, starts } = fake({
    main: { model: "openai/gpt-6-luna" },
    sub: { parentID: "main", model: "anthropic/sub" },
    fork: { model: "google/fork", fork: "sub", start: { by: "user" } },
  });
  expect(await mainSessionModel(reader, "fork")).toBe("openai/gpt-6-luna");
  expect(starts).toEqual(["fork", "sub", "main"]);
});

test("a fork of a fork of a subagent follows the source chain to its parent", async () => {
  const { reader, starts } = fake({
    main: { model: "openai/gpt-6-luna" },
    sub: { parentID: "main", model: "anthropic/sub" },
    first: { model: "google/first", fork: "sub", start: { by: "user" } },
    second: { model: "google/second", fork: "first", start: { by: "user" } },
  });
  expect(await mainSessionModel(reader, "second")).toBe("openai/gpt-6-luna");
  expect(starts).toEqual(["second", "sub", "main"]);
});

test("a fork of an ordinary session keeps its own model and never asks the source's start", async () => {
  const { reader, starts } = fake({
    source: {
      model: "anthropic/source",
      start: { by: "session", sessionID: "somewhere" },
    },
    fork: { model: "google/fork", fork: "source", start: { by: "user" } },
  });
  expect(await mainSessionModel(reader, "fork")).toBe("google/fork");
  expect(starts).toEqual(["fork"]);
});

test("a fork whose source is gone keeps its own model", async () => {
  const { reader, starts } = fake({
    fork: { model: "google/fork", fork: "gone", start: { by: "user" } },
  });
  expect(await mainSessionModel(reader, "fork")).toBe("google/fork");
  expect(starts).toEqual(["fork"]);
});

test("a fork whose source cannot be read is not known", async () => {
  const { reader } = fake({
    fork: { model: "google/fork", fork: "broken", start: { by: "user" } },
    broken: { model: "anthropic/broken", fails: true },
  });
  expect(await mainSessionModel(reader, "fork")).toBeUndefined();
});

test("a fork whose source comes back to a seen session is not known", async () => {
  const { reader } = fake({
    a: { model: "one/a", fork: "b", start: { by: "user" } },
    b: { model: "two/b", fork: "a" },
  });
  expect(await mainSessionModel(reader, "a")).toBeUndefined();
});

test("sources count against MAX_STEPS", async () => {
  const entries: Record<string, Entry> = {
    fork0: { model: "google/fork", fork: "fork1", start: { by: "user" } },
  };
  for (let level = 1; level <= 8; level += 1)
    entries[`fork${level}`] = { model: "other/x", fork: `fork${level + 1}` };
  entries.fork9 = { model: "other/ordinary" };
  expect(await mainSessionModel(fake(entries).reader, "fork0")).toBeUndefined();
  expect(
    await mainSessionModel(
      fake({ ...entries, fork8: { model: "other/ordinary" } }).reader,
      "fork0",
    ),
  ).toBe("google/fork");
});

test.each([
  [6, "google/main"],
  [7, undefined],
])(
  "the walk goes on from a source with the steps already used: %p parents",
  async (parents, expected) => {
    const entries: Record<string, Entry> = {
      fork: { model: "google/fork", fork: "source" },
      source: { fork: "child" },
      child: { parentID: "up1" },
    };
    for (let level = 1; level < parents; level += 1)
      entries[`up${level}`] = { parentID: `up${level + 1}` };
    entries[`up${parents}`] = { model: "google/main" };
    expect(await mainSessionModel(fake(entries).reader, "fork")).toBe(expected);
  },
);

test("a followed model whose ID starts with a slash counts", async () => {
  const model = "llamacpp//models/q.gguf";
  expect(await mainSessionModel(fake({ main: { model } }).reader, "main")).toBe(
    model,
  );
  expect(
    await mainSessionModel(fake({ main: { answer: model } }).reader, "main"),
  ).toBe(model);
});

test.each([
  "/models/q.gguf",
  "llamacpp/",
  " llamacpp//models/q.gguf",
  "llamacpp//models/q.gguf ",
  "llamacpp/ /models/q.gguf",
  "nonsense",
])("a followed model %p is refused", async (model) => {
  expect(
    await mainSessionModel(fake({ main: { model } }).reader, "main"),
  ).toBeUndefined();
});

test("the fixed model and escalation reviewer still refuse a model ID that starts with a slash", () => {
  const model = "llamacpp//models/q.gguf";
  expect(isProviderModelId(model)).toBe(false);
  expect(isReviewerModel(model)).toBe(false);
  const resolved = resolveConfig({ model, escalationReviewer: { model } });
  expect(resolved.model).toBe("openai/gpt-6-luna");
  expect(resolved.escalationReviewer).toBeUndefined();
  expect(resolved.configDegraded).toEqual([
    "config model is invalid and was ignored",
  ]);
});
