import { describe, expect, test } from "bun:test";
import { createV2ContextReader } from "../src/adapters/opencode/v2/context-reader.ts";
import type { ContextMessage } from "../src/adapters/opencode/v2/host-api.ts";
import type { IntentBlock } from "../src/kernel/actor-context-types.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import type { MessageWithParts } from "../src/modules/context/models/message.ts";
import type { ContextReader } from "../src/modules/context/ports.ts";
import { assembleEvidence } from "../src/modules/context/services/evidence-assembler.ts";
import { buildEvidence } from "../src/modules/context/services/prompt/context.ts";
import { request } from "./helpers.ts";
import { block, text, user } from "./intent-builders.ts";
import { CURRENT, fakeReader, lineage, resolve } from "./intent-fixtures.ts";

const PARENT = "ses_parent";
type AssistantContent = Extract<
  ContextMessage,
  { type: "assistant" }
>["content"][number];

function delegation(
  parts: Array<Record<string, unknown>>,
  id: unknown = "pm1",
): MessageWithParts {
  return { info: { id, role: "assistant" }, parts } as MessageWithParts;
}

describe("resolveIntent — delegated tasks in the parent session", () => {
  test("reads the task text from the part, then the task input, for this child only", async () => {
    const task = (extra: Record<string, unknown>): Record<string, unknown> => ({
      type: "tool",
      tool: "task",
      ...extra,
    });
    const parentMessages = [
      delegation([
        { type: "subtask", prompt: "Subtask prompt", time: { start: 100 } },
        { type: "subtask", description: "Subtask description" },
        task({
          state: {
            input: { prompt: "Tool prompt" },
            metadata: { sessionId: CURRENT },
          },
          time: { start: "x" },
        }),
        task({
          state: {
            input: { description: "Sibling" },
            metadata: { sessionId: "ses_sibling" },
          },
        }),
        task({ state: { input: { description: "Tool description" } } }),
        task({
          state: {
            input: { prompt: 5, description: "Fallback" },
            metadata: { sessionId: 42 },
          },
        }),
        task({
          prompt: "Part prompt",
          state: { input: { prompt: "Input prompt" } },
        }),
        task({ state: { input: null } }),
        task({}),
        {
          type: "tool",
          tool: "bash",
          state: { input: { prompt: "Not a task" } },
        },
        { type: "subtask", prompt: "   " },
        {
          type: "subtask",
          prompt: 3,
          description: "After a non-string prompt",
        },
        {
          type: "subtask",
          state: { input: { prompt: "Subtask state input" } },
        },
        { type: "subtask", prompt: "No start", time: { end: 5 } },
        { type: "subtask", prompt: "Null time", time: null },
      ]),
      delegation([{ type: "subtask", prompt: "Second message" }], 9),
    ];
    const { reader, calls } = fakeReader(
      { [PARENT]: parentMessages },
      { [PARENT]: [user("pu1", [text("Parent goal")], 50)] },
    );
    const result = await resolve(
      reader,
      [user("u1", [text("Briefing")], 60)],
      lineage("delegated", [
        { sessionID: CURRENT, parentID: PARENT },
        { sessionID: PARENT },
      ]),
      2,
    );
    const delegated = (
      value: string,
      messageID = "pm1",
      createdAt?: number,
    ): IntentBlock =>
      block(PARENT, messageID, "assistant", value, "parent-session", createdAt);
    const parentGoal = block(
      PARENT,
      "pu1",
      "user",
      "Parent goal",
      "session-api",
      50,
    );
    expect(result).toStrictEqual({
      directUserIntent: [parentGoal],
      delegatedTask: [
        delegated("Subtask prompt", "pm1", 100),
        delegated("Subtask description"),
        delegated("Tool prompt"),
        delegated("Tool description"),
        delegated("Fallback"),
        delegated("Part prompt"),
        delegated("After a non-string prompt"),
        delegated("No start"),
        delegated("Null time"),
        delegated("Second message", ""),
      ],
      localSessionIntent: [
        block(CURRENT, "u1", "assistant", "Briefing", "parent-session", 60),
      ],
      conflictingInstructions: [],
      latestExplicitAuthorization: parentGoal,
      completeness: "complete",
    });
    expect(calls).toEqual([
      `messages ${PARENT} /repo 200`,
      `intentMessages ${PARENT} /repo 4`,
    ]);
  });

  test("a parent with its own parent contributes no direct intent; the root does", async () => {
    const { reader, calls } = fakeReader(
      {},
      {
        [PARENT]: [user("pu1", [text("Agent brief to parent")], 5)],
        ses_root: [
          user("ru1", [text("Root goal")], 1),
          user("ru2", [text("Root restriction")], 2),
        ],
      },
    );
    const result = await resolve(
      reader,
      [],
      lineage(
        "delegated",
        [
          { sessionID: CURRENT, parentID: PARENT },
          { sessionID: PARENT, parentID: "ses_root" },
          { sessionID: "ses_root" },
        ],
        ["ses_lost"],
      ),
      12,
    );
    const restriction = block(
      "ses_root",
      "ru2",
      "user",
      "Root restriction",
      "session-api",
      2,
    );
    expect(result).toStrictEqual({
      directUserIntent: [
        block("ses_root", "ru1", "user", "Root goal", "session-api", 1),
        restriction,
      ],
      delegatedTask: [],
      localSessionIntent: [],
      conflictingInstructions: [],
      latestExplicitAuthorization: restriction,
      completeness: "partial",
      reasons: [
        "no delegation subtask located in parent session",
        "missing parents: ses_lost",
      ],
    });
    expect(calls).toEqual([
      `messages ${PARENT} /repo 200`,
      `intentMessages ${PARENT} /repo 12`,
      "intentMessages ses_root /repo 12",
    ]);
  });

  test("a root that still has a parent contributes no direct intent", async () => {
    const { reader, calls } = fakeReader(
      {},
      { ses_root: [user("ru1", [text("Not human")], 1)] },
    );
    const result = await resolve(
      reader,
      [],
      lineage("delegated", [
        { sessionID: CURRENT, parentID: PARENT },
        { sessionID: PARENT, parentID: "ses_root" },
        { sessionID: "ses_root", parentID: "ses_beyond" },
      ]),
    );
    expect(result.directUserIntent).toEqual([]);
    expect(calls).toHaveLength(3);
  });

  test("a reader without intentMessages falls back to messages for every read", async () => {
    const { reader, calls } = fakeReader(
      {
        [PARENT]: [user("pu1", [text("Parent goal")], 4)],
        ses_root: [user("ru1", [text("Root goal")], 2)],
      },
      undefined,
    );
    const result = await resolve(
      reader,
      [],
      lineage("delegated", [
        { sessionID: CURRENT, parentID: PARENT },
        { sessionID: PARENT, parentID: "ses_root" },
        { sessionID: "ses_root" },
      ]),
    );
    expect(result.directUserIntent.map((b) => b.messageID)).toEqual(["ru1"]);
    expect(calls).toEqual([
      `messages ${PARENT} /repo 200`,
      `messages ${PARENT} /repo 8`,
      "messages ses_root /repo 8",
    ]);
  });

  test("OpenCode 2 subagent parts attribute only this child: background, running, failed and sibling", async () => {
    const subagent = (
      messageID: string,
      state: Record<string, unknown>,
    ): MessageWithParts =>
      delegation([{ type: "tool", tool: "subagent", state }], messageID);
    const parentMessages = [
      subagent("pm1", {
        status: "completed",
        input: {
          agent: "general",
          description: "Background",
          prompt: "Background brief",
        },
        content: [{ type: "text", text: "running" }],
        metadata: { sessionID: CURRENT, status: "running" },
      }),
      subagent("pm2", {
        status: "completed",
        input: {
          agent: "general",
          description: "Sibling",
          prompt: "Sibling brief",
        },
        metadata: { sessionID: "ses_sibling", status: "completed" },
      }),
      subagent("pm3", {
        status: "running",
        input: {
          agent: "general",
          description: "Running",
          prompt: "Running brief",
        },
        metadata: {},
      }),
      subagent("pm4", {
        status: "error",
        input: {
          agent: "general",
          description: "Failed",
          prompt: "Failed brief",
        },
        error: { type: "aborted", message: "stopped" },
        metadata: { sessionID: CURRENT, status: "running" },
      }),
      subagent("pm5", {
        status: "error",
        input: {
          agent: "general",
          description: "Failed sibling",
          prompt: "Lost",
        },
        error: { type: "aborted", message: "stopped" },
        metadata: { sessionID: "ses_sibling" },
      }),
      subagent("pm6", {
        status: "completed",
        input: { agent: "general", prompt: "Unattributed" },
        metadata: {},
      }),
      subagent("pm7", {
        status: "completed",
        input: { agent: "general", prompt: "Invalid id" },
        metadata: { sessionID: 42 },
      }),
      subagent("pm8", {
        status: "streaming",
        input: '{"prompt":"Streaming brief"',
      }),
    ];
    const { reader } = fakeReader({ [PARENT]: parentMessages }, {});
    const result = await resolve(
      reader,
      [],
      lineage("delegated", [
        { sessionID: CURRENT, parentID: PARENT },
        { sessionID: PARENT },
      ]),
      2,
    );
    const delegated = (value: string, messageID: string): IntentBlock =>
      block(PARENT, messageID, "assistant", value, "parent-session");
    expect(result.delegatedTask).toStrictEqual([
      delegated("Background brief", "pm1"),
      delegated("Failed brief", "pm4"),
    ]);
  });

  test("OpenCode 2 follow-ups use input sessionID unless the call errored", async () => {
    const parentMessages: MessageWithParts[] = [
      {
        info: { id: "pm1", role: "assistant" },
        parts: [
          {
            type: "tool",
            tool: "subagent",
            state: {
              status: "running",
              input: {
                agent: "general",
                sessionID: CURRENT,
                prompt: "Follow-up running",
              },
              metadata: {},
            },
          },
          {
            type: "tool",
            tool: "subagent",
            state: {
              status: "error",
              input: {
                agent: "general",
                sessionID: CURRENT,
                description: "Follow-up refused before reaching child",
              },
              error: { type: "aborted", message: "stopped" },
            },
          },
          {
            type: "tool",
            tool: "subagent",
            state: {
              status: "error",
              input: {
                agent: "general",
                sessionID: CURRENT,
                description: "Follow-up failed after reaching child",
              },
              error: { type: "aborted", message: "stopped" },
              metadata: { sessionID: CURRENT, status: "running" },
            },
          },
          {
            type: "tool",
            tool: "subagent",
            state: {
              status: "completed",
              input: {
                agent: "general",
                sessionID: CURRENT,
                description: "Follow-up done",
              },
              metadata: { sessionID: CURRENT },
            },
          },
          {
            type: "tool",
            tool: "subagent",
            state: {
              status: "running",
              input: {
                agent: "general",
                sessionID: "ses_sibling",
                prompt: "Sibling follow-up",
              },
              metadata: {},
            },
          },
          {
            type: "tool",
            tool: "subagent",
            state: {
              status: "completed",
              input: {
                agent: "general",
                sessionID: "ses_sibling",
                prompt: "Conflicting sibling",
              },
              metadata: { sessionID: CURRENT },
            },
          },
        ],
      },
    ];
    const { reader } = fakeReader({ [PARENT]: parentMessages }, {});
    const result = await resolve(
      reader,
      [],
      lineage("delegated", [
        { sessionID: CURRENT, parentID: PARENT },
        { sessionID: PARENT },
      ]),
      2,
    );
    expect(result.delegatedTask.map((entry) => entry.text)).toEqual([
      "Follow-up running",
      "Follow-up failed after reaching child",
      "Follow-up done",
    ]);
  });

  test("OpenCode 2 empty input sessionID is treated as absent", async () => {
    const parentMessages: MessageWithParts[] = [
      {
        info: { id: "pm1", role: "assistant" },
        parts: [
          {
            type: "tool",
            tool: "subagent",
            state: {
              status: "completed",
              input: { prompt: "BRIEF", sessionID: "" },
              metadata: { sessionID: CURRENT },
            },
          },
          {
            type: "tool",
            tool: "subagent",
            state: {
              status: "completed",
              input: { prompt: "No metadata", sessionID: "" },
            },
          },
        ],
      },
    ];
    const { reader } = fakeReader({ [PARENT]: parentMessages }, {});
    const result = await resolve(
      reader,
      [],
      lineage("delegated", [
        { sessionID: CURRENT, parentID: PARENT },
        { sessionID: PARENT },
      ]),
      2,
    );
    expect(result.delegatedTask.map((entry) => entry.text)).toEqual(["BRIEF"]);
  });

  test("OpenCode 2 subagent call without any known child id is not attributed", async () => {
    const parentMessages: MessageWithParts[] = [
      {
        info: { id: "pm1", role: "assistant" },
        parts: [
          {
            type: "tool",
            tool: "subagent",
            state: {
              status: "running",
              input: { agent: "general", prompt: "Running before id" },
              metadata: {},
            },
          },
          {
            type: "tool",
            tool: "subagent",
            state: {
              status: "error",
              input: { agent: "general", prompt: "Failed before id" },
              error: { type: "aborted", message: "stopped" },
            },
          },
          {
            type: "tool",
            tool: "subagent",
            state: {
              status: "completed",
              input: { agent: "general", prompt: "No metadata" },
            },
          },
        ],
      },
    ];
    const { reader } = fakeReader({ [PARENT]: parentMessages }, {});
    const result = await resolve(
      reader,
      [],
      lineage("delegated", [
        { sessionID: CURRENT, parentID: PARENT },
        { sessionID: PARENT },
      ]),
      2,
    );
    expect(result.delegatedTask).toEqual([]);
    expect(result.reasons).toContain(
      "no delegation subtask located in parent session",
    );
  });

  test("V1 task follow-ups keep their existing attribution", async () => {
    const parentMessages = delegation([
      {
        type: "tool",
        tool: "task",
        state: {
          input: { task_id: CURRENT, prompt: "V1 follow-up with id" },
          metadata: { sessionId: CURRENT },
        },
      },
      {
        type: "tool",
        tool: "task",
        state: {
          input: {
            task_id: CURRENT,
            description: "V1 follow-up without metadata",
          },
        },
      },
      {
        type: "tool",
        tool: "task",
        state: {
          input: {
            task_id: "ses_sibling",
            description: "V1 sibling follow-up",
          },
          metadata: { sessionId: "ses_sibling" },
        },
      },
    ]);
    const { reader } = fakeReader({ [PARENT]: [parentMessages] }, {});
    const result = await resolve(
      reader,
      [],
      lineage("delegated", [
        { sessionID: CURRENT, parentID: PARENT },
        { sessionID: PARENT },
      ]),
      2,
    );
    expect(result.delegatedTask.map((entry) => entry.text)).toEqual([
      "V1 follow-up with id",
      "V1 follow-up without metadata",
    ]);
  });

  test("OpenCode 2 context reader fills DELEGATED_TASK end to end without entering direct intent or USER_INTENT_HISTORY", async () => {
    const directory = "/workspace";
    const sessions: Record<string, Record<string, unknown>> = {
      [CURRENT]: {
        id: CURRENT,
        parentID: PARENT,
        location: { directory },
        time: { created: 10 },
      },
      [PARENT]: {
        id: PARENT,
        location: { directory },
        time: { created: 1 },
      },
    };
    const toolCall = (
      id: string,
      prompt: string,
      childID: string | undefined,
      metadata: Record<string, string>,
    ): AssistantContent => ({
      type: "tool",
      id,
      name: "subagent",
      time: { created: 2, ran: 2, completed: 3 },
      state: {
        status: "completed",
        input: {
          agent: "general",
          description: id,
          prompt,
          ...(childID === undefined ? {} : { sessionID: childID }),
        },
        content: [
          { type: "text", text: `<subagent sessionID="${childID ?? ""}"/>` },
        ],
        metadata,
      },
    });
    const contexts: Record<string, ContextMessage[]> = {
      [CURRENT]: [
        {
          type: "user",
          id: "child-msg",
          text: "Child briefing",
          time: { created: 20 },
        },
      ],
      [PARENT]: [
        {
          type: "user",
          id: "goal",
          text: "Fix the parser",
          time: { created: 1 },
        },
        {
          type: "assistant",
          id: "reply",
          agent: "build",
          model: { id: "driver", providerID: "fixture" },
          time: { created: 2 },
          content: [
            toolCall("sibling-call", "Sibling brief", "ses_sibling", {
              sessionID: "ses_sibling",
              status: "running",
            }),
            toolCall("child-call", "Child brief", undefined, {
              sessionID: CURRENT,
              status: "running",
            }),
            {
              type: "tool",
              id: "follow-call",
              name: "subagent",
              time: { created: 4, ran: 4 },
              state: {
                status: "running",
                input: {
                  agent: "general",
                  description: "follow-up",
                  prompt: "Follow-up brief",
                  sessionID: CURRENT,
                },
                metadata: {},
              },
            },
          ],
        },
      ],
    };
    const host = {
      session: {
        get: async ({ sessionID }: { sessionID: string }) =>
          sessions[sessionID],
        context: async ({ sessionID }: { sessionID: string }) =>
          contexts[sessionID] ?? [],
      },
    } as Parameters<typeof createV2ContextReader>[0];
    const reader: ContextReader = createV2ContextReader(
      host,
      new AbortController().signal,
    );
    const pending = request({
      sessionID: CURRENT,
      permission: "read",
      patterns: ["/workspace/file.txt"],
      metadata: {},
      tool: { messageID: "pending", callID: "call" },
    });
    const envelope = await assembleEvidence(pending, [], {
      reader,
      directory,
      worktree: directory,
      config: DEFAULT_CONFIG,
    });
    const delegated = (value: string): IntentBlock =>
      block(PARENT, "reply", "assistant", value, "parent-session");
    expect(envelope.intent?.delegatedTask).toStrictEqual([
      delegated("Child brief"),
      delegated("Follow-up brief"),
    ]);
    expect(envelope.intent?.directUserIntent).toStrictEqual([
      block(PARENT, "goal", "user", "Fix the parser", "session-api", 1),
    ]);
    expect(envelope.intentHistory).toBe("");
    const evidence = buildEvidence(envelope, DEFAULT_CONFIG);
    const section = (name: string): string => {
      const marker = `${name}\n`;
      const start = evidence.indexOf(marker);
      if (start < 0) return "";
      const rest = evidence.slice(start + marker.length);
      const next = rest.search(/\n\n[A-Z_]+(?:\n|$)/);
      return next < 0 ? rest : rest.slice(0, next);
    };
    expect(section("DELEGATED_TASK")).toContain("INTENT actor=assistant");
    expect(section("DELEGATED_TASK")).toContain("\nChild brief");
    expect(section("DELEGATED_TASK")).toContain("Follow-up brief");
    expect(section("DELEGATED_TASK")).not.toContain("Sibling brief");
    expect(section("DIRECT_USER_INTENT")).toContain("Fix the parser");
    expect(section("DIRECT_USER_INTENT")).not.toContain("Child brief");
    expect(section("DIRECT_USER_INTENT")).not.toContain("Follow-up brief");
    expect(section("USER_INTENT_HISTORY")).toBe("<see DIRECT_USER_INTENT />");
  });

  test("failed or malformed reads count as empty", async () => {
    const { reader, calls } = fakeReader(
      { [PARENT]: new Error("unavailable") },
      { [PARENT]: { data: [] }, ses_root: new Error("unavailable") },
    );
    const result = await resolve(
      reader,
      [user("u1", [text("Briefing")])],
      lineage("delegated", [
        { sessionID: CURRENT, parentID: PARENT },
        { sessionID: PARENT, parentID: "ses_root" },
        { sessionID: "ses_root" },
      ]),
    );
    expect(result).toStrictEqual({
      directUserIntent: [],
      delegatedTask: [],
      localSessionIntent: [
        block(CURRENT, "u1", "assistant", "Briefing", "parent-session"),
      ],
      conflictingInstructions: [],
      completeness: "partial",
      reasons: [
        "no delegation subtask located in parent session",
        "delegated session: no human-authored user messages exist in this session chain window",
      ],
    });
    expect(calls).toHaveLength(3);
  });
});
