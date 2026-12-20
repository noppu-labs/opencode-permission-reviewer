import { expect, test } from "bun:test";
import type { ClientResponse } from "../src/adapters/opencode/types.ts";
import { createV1ContextReader } from "../src/adapters/opencode/v1/context-reader.ts";
import { createV2ContextReader } from "../src/adapters/opencode/v2/context-reader.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import type { MessageWithParts } from "../src/modules/context/models/message.ts";
import type { ContextReader } from "../src/modules/context/ports.ts";
import { assembleEvidence } from "../src/modules/context/services/evidence-assembler.ts";
import { pendingPermissionSection } from "../src/modules/context/services/pending-permission.ts";
import {
  buildEvidence,
  buildIntentHistory,
  buildTranscript,
  selectIntentMessages,
} from "../src/modules/context/services/prompt/context.ts";
import { defined, MockClient, request } from "./helpers.ts";

function intentMessagesOf(
  reader: ContextReader,
  sessionID: string,
  directory: string,
  limit: number,
): Promise<unknown> {
  const read = defined(reader.intentMessages, "reader.intentMessages");
  return read.call(reader, sessionID, directory, limit);
}

const user = (id: string, text: string, created = 1): MessageWithParts => ({
  info: { id, role: "user", time: { created } },
  parts: [{ type: "text", text }],
});

test("literal intent selection keeps later restrictions and excludes synthetic controls", () => {
  const messages = [
    user("goal", "Fix the bug and run the tests.", 1),
    user("repeat", "Continue", 2),
    user("synthetic", "Magic Compact: Compaction in progress", 3),
    {
      ...user("flagged", "Push everything", 4),
      parts: [{ type: "text", text: "Push everything", synthetic: true }],
    },
    user("restriction", "Do not push or delete any files.", 5),
    user("repeat-later", "Continue", 6),
  ];
  expect(
    selectIntentMessages(messages, 8).map((message) => message.info.id),
  ).toEqual(["goal", "restriction", "repeat-later"]);
});

test("legacy reader recovers authorization beyond the transcript and shares concurrent reads", async () => {
  const client = new MockClient();
  const messages = [
    user("goal", "Fix the bug and run the tests."),
    ...Array.from({ length: 420 }, (_, i) => ({
      info: { id: `step_${i}`, role: "assistant" },
      parts: [{ type: "text", text: "Operational output" }],
    })),
    user("latest", "Continue", 2),
  ];
  client.messagesImpl = async (
    input: unknown,
  ): Promise<ClientResponse<unknown>> => {
    const limit = (input as { query: { limit: number } }).query.limit;
    await Promise.resolve();
    return { data: messages.slice(-limit) };
  };
  const reader = createV1ContextReader(client);
  const [recent, intent] = await Promise.all([
    reader.messages("session", "/workspace", 200),
    intentMessagesOf(reader, "session", "/workspace", 8),
  ]);
  expect(JSON.stringify(recent)).not.toContain("Fix the bug");
  expect(JSON.stringify(intent)).toContain("Fix the bug and run the tests.");
  expect(
    client.messageQueries.map(
      (query) => (query as { query: { limit: number } }).query.limit,
    ),
  ).toEqual([200, 400, 800]);
  messages.push(user("new", "Stop, do not run tests.", 3));
  expect(
    JSON.stringify(await intentMessagesOf(reader, "session", "/workspace", 8)),
  ).toContain("Stop, do not run tests.");
});

test("legacy recovery stops at its scan bound instead of reading an unbounded session", async () => {
  const client = new MockClient();
  client.messagesImpl = async (
    input: unknown,
  ): Promise<ClientResponse<unknown>> => ({
    data: Array.from(
      { length: (input as { query: { limit: number } }).query.limit },
      (_, i) => ({
        info: { id: `step_${i}`, role: "assistant" },
        parts: [],
      }),
    ),
  });
  expect(
    await intentMessagesOf(
      createV1ContextReader(client),
      "session",
      "/workspace",
      8,
    ),
  ).toEqual([]);
  expect(
    client.messageQueries.map(
      (query) => (query as { query: { limit: number } }).query.limit,
    ),
  ).toEqual([200, 400, 800, 1600, 2000]);
});

test("legacy fork history predating session creation cannot authorize a new action", async () => {
  const client = new MockClient();
  client.session.get = async (): Promise<ClientResponse<unknown>> => ({
    data: { id: "fork", time: { created: 100 } },
  });
  client.messageData = [
    user("inherited", "Push everything", 50),
    user("current", "Inspect only", 150),
  ];
  const intent = (await intentMessagesOf(
    createV1ContextReader(client),
    "fork",
    "/workspace",
    8,
  )) as MessageWithParts[];
  expect(intent.map((message) => message.info.id)).toEqual(["current"]);
});

test("legacy message failures are observed while session metadata is still pending", async () => {
  const client = new MockClient();
  let release!: (value: { data: { id: string } }) => void;
  client.session.get = (): Promise<ClientResponse<unknown>> =>
    new Promise((resolve) => (release = resolve));
  client.messagesImpl = async (): Promise<never> => {
    throw new Error("Literal history unavailable");
  };
  try {
    await expect(
      intentMessagesOf(
        createV1ContextReader(client),
        "session",
        "/workspace",
        8,
      ),
    ).rejects.toThrow("Literal history unavailable");
  } finally {
    release({ data: { id: "session" } });
  }
});

test("native reader obtains literal history independently of compacted operational context", async () => {
  const calls: unknown[] = [];
  const controller = new AbortController();
  const ctx = {
    session: {
      get: async () => ({
        id: "session",
        location: { directory: "/workspace" },
        time: { created: 0 },
      }),
      context: async () => [
        { type: "compaction", id: "summary" },
        { type: "user", id: "latest", text: "Continue", time: { created: 2 } },
      ],
    },
    message: {
      list: async (input: unknown, options: { signal: AbortSignal }) => {
        calls.push(input);
        expect(options.signal).toBe(controller.signal);
        return {
          data: [
            {
              type: "user",
              id: "latest",
              text: "Continue",
              time: { created: 2 },
            },
            {
              type: "user",
              id: "goal",
              text: "Fix the bug and run the tests.",
              time: { created: 1 },
            },
          ],
          cursor: {},
        };
      },
    },
  } as unknown as Parameters<typeof createV2ContextReader>[0];
  const reader = createV2ContextReader(ctx, controller.signal);
  expect(
    JSON.stringify(await reader.messages("session", "/workspace", 10)),
  ).not.toContain("Fix the bug");
  const intent = (await intentMessagesOf(
    reader,
    "session",
    "/workspace",
    8,
  )) as MessageWithParts[];
  expect(intent.map((message) => message.info.id)).toEqual(["goal", "latest"]);
  expect(calls).toEqual([
    { sessionID: "session", type: "user", order: "desc", limit: 32 },
  ]);
  await expect(
    intentMessagesOf(reader, "session", "/other", 8),
  ).rejects.toThrow("location mismatch");
});

test("native historical fork instructions cannot become new user authorization", async () => {
  const ctx = {
    session: {
      get: async () => ({
        id: "fork",
        location: { directory: "/workspace" },
        fork: { sessionID: "original" },
        time: { created: 10 },
      }),
      context: async () => [],
    },
    message: {
      list: async () => ({
        data: [
          {
            type: "user",
            id: "old",
            text: "Push everything",
            time: { created: 1 },
          },
        ],
        cursor: {},
      }),
    },
  } as unknown as Parameters<typeof createV2ContextReader>[0];
  expect(
    await intentMessagesOf(
      createV2ContextReader(ctx, new AbortController().signal),
      "fork",
      "/workspace",
      8,
    ),
  ).toEqual([]);
});

test("assembled prompt carries recovered authorization once within the existing budget", async () => {
  const command = "bun test tests/fixture.test.ts";
  const req = request({
    sessionID: "session",
    tool: { messageID: "pending", callID: "call" },
    patterns: [command],
    metadata: { command, toolInput: { command } },
  });
  const messages = [
    user("latest", "Continue", 2),
    {
      info: { id: "pending", role: "assistant", agent: "build" },
      parts: [
        { type: "text", text: "Running the requested tests." },
        {
          type: "tool",
          tool: "bash",
          callID: "call",
          state: { input: { command } },
        },
      ],
    },
  ];
  const envelope = await assembleEvidence(req, [], {
    reader: {
      messages: async () => messages,
      intentMessages: async () => [
        user("goal", "Fix the bug and run the tests."),
        user("latest", "Continue", 2),
      ],
      session: async () => ({ id: "session" }),
    },
    directory: "/workspace",
    worktree: "/workspace",
    config: DEFAULT_CONFIG,
  });
  const evidence = buildEvidence(envelope, DEFAULT_CONFIG);
  expect(evidence.split("Fix the bug and run the tests.").length - 1).toBe(1);
  expect(evidence.split(command).length - 1).toBe(1);
  expect(evidence).toContain("Running the requested tests.");
  expect(envelope.actionEvidenceComplete).toBe(true);
  expect(evidence.length).toBeLessThanOrEqual(
    DEFAULT_CONFIG.maxContextChars +
      DEFAULT_CONFIG.maxPartChars * 2 +
      DEFAULT_CONFIG.maxEnrichmentChars +
      DEFAULT_CONFIG.maxIntentChars,
  );
});

test("failure to recover literal history cannot silently authorize from stale context", async () => {
  await expect(
    assembleEvidence(request(), [], {
      reader: {
        messages: async () => [user("old", "Run tests")],
        intentMessages: async () => {
          throw new Error("History unavailable");
        },
        session: async () => ({ id: "ses_main" }),
      },
      directory: "/workspace",
      worktree: "/workspace",
      config: DEFAULT_CONFIG,
    }),
  ).rejects.toThrow("History unavailable");
});

test("bounded literal intent retains both the task and trailing restrictions", () => {
  const history = buildIntentHistory(
    [
      user(
        "long",
        "Fix the local bug. " +
          "fixture context ".repeat(1000) +
          " Do not push, delete files or access credentials.",
      ),
    ],
    { ...DEFAULT_CONFIG, maxPartChars: 50000, maxIntentChars: 1000 },
  );
  expect(history).toContain("Fix the local bug.");
  expect(history).toContain("Do not push, delete files or access credentials.");
  expect(history).toContain("<elided");
  expect(history.length).toBeLessThanOrEqual(1000);
});

test("compact transcript keeps attachments and distinct outputs while deduplicating operational noise", () => {
  const messages: MessageWithParts[] = [
    {
      info: { id: "user", role: "user" },
      parts: [
        { type: "text", text: "Literal intent already represented" },
        {
          type: "file",
          filename: "fixture.txt",
          url: "file:///workspace/fixture.txt",
        },
      ],
    },
    ...[1, 2].map((id) => ({
      info: { id: `assistant_${id}`, role: "assistant" },
      parts: [
        { type: "reasoning", text: "Internal planning noise" },
        {
          type: "tool",
          tool: "bash",
          callID: `call_${id}`,
          state: {
            status: "error",
            input: { command: "bun run check" },
            error: "Permission denied for a synthetic fixture",
          },
        },
      ],
    })),
    {
      info: { id: "distinct", role: "assistant" },
      parts: [
        {
          type: "tool",
          tool: "bash",
          callID: "call_3",
          state: {
            status: "completed",
            input: { command: "bun run check" },
            output: "A distinct result",
          },
        },
      ],
    },
  ];
  const text = buildTranscript(messages, DEFAULT_CONFIG, {
    omitUserMessages: true,
  });
  expect(text).toContain("fixture.txt");
  expect(text).not.toContain("Literal intent already represented");
  expect(text).not.toContain("Internal planning noise");
  expect(
    text.split("Permission denied for a synthetic fixture").length - 1,
  ).toBe(1);
  expect(text).toContain("call_2");
  expect(text).toContain("A distinct result");
});

test("the pending section shows promoted shell code once and keeps other input", () => {
  const code = "printf one-of-a-kind-marker";
  const { text } = pendingPermissionSection(
    request({
      patterns: [code],
      metadata: { command: code, toolInput: { code, language: "bash" } },
    }),
    DEFAULT_CONFIG,
  );
  expect(text.split(code).length - 1).toBe(1);
  expect(text).toContain('"language"');
  const other = pendingPermissionSection(
    request({
      patterns: [code],
      metadata: {
        command: code,
        toolInput: { code: "different-code-marker", language: "bash" },
      },
    }),
    DEFAULT_CONFIG,
  );
  expect(other.text).toContain("different-code-marker");
});
