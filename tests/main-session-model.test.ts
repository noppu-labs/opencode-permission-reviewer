import { expect, test } from "bun:test";
import {
  mainSessionModel,
  type SessionModelReader,
  type SessionStart,
} from "../src/modules/review/services/main-session-model.ts";

interface Entry {
  parentID?: string;
  model?: string;
  answer?: string;
  start?: SessionStart;
}

interface Fake {
  reader: SessionModelReader;
  reads: string[];
}

function fake(
  entries: Record<string, Entry>,
  overrides: Partial<SessionModelReader> = {},
): Fake {
  const reads: string[] = [];
  const reader: SessionModelReader = {
    async session(
      id: string,
    ): Promise<{ parentID?: string; model?: string } | undefined> {
      reads.push(id);
      const entry = entries[id];
      if (entry === undefined) return undefined;
      return {
        ...(entry.parentID === undefined ? {} : { parentID: entry.parentID }),
        ...(entry.model === undefined ? {} : { model: entry.model }),
      };
    },
    async newestAnswerModel(id: string): Promise<string | undefined> {
      return entries[id]?.answer;
    },
    async startedBy(id: string): Promise<SessionStart> {
      return entries[id]?.start ?? { by: "user" };
    },
    ...overrides,
  };
  return { reader, reads };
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
