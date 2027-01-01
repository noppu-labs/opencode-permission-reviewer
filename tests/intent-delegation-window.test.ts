import { describe, expect, test } from "bun:test";
import { createV1ContextReader } from "../src/adapters/opencode/v1/context-reader.ts";
import type { ContextMessage } from "../src/adapters/opencode/v2/host-api.ts";
import type { MessageWithParts } from "../src/modules/context/models/message.ts";
import type { ContextReader } from "../src/modules/context/ports.ts";
import { MockClient } from "./helpers.ts";
import { text, user } from "./intent-builders.ts";
import {
  CURRENT,
  delegation,
  fakeReader,
  lineage,
  PARENT,
  resolve,
} from "./intent-fixtures.ts";
import {
  type AssistantContent,
  subagentCall,
  subagentFollowUpCall,
  v2Assistant,
  v2Reader,
} from "./intent-v2-fixtures.ts";

const TASK = "Run the probe.";
const SIBLING_TASK = "Sibling probe.";
const FOLLOW_UP = "Continue the probe.";

function later(count: number, offset = 0): MessageWithParts[] {
  return Array.from({ length: count }, (_, index) =>
    delegation([], `later_${offset + index}`),
  );
}

function subagentPart(
  prompt: string,
  childID = CURRENT,
): Record<string, unknown> {
  return {
    type: "tool",
    tool: "subagent",
    state: {
      status: "completed",
      input: { agent: "general", prompt },
      metadata: { sessionID: childID },
    },
  };
}

function subagentFollowUp(prompt: string): Record<string, unknown> {
  return {
    type: "tool",
    tool: "subagent",
    state: {
      status: "running",
      input: { agent: "general", prompt, sessionID: CURRENT },
      metadata: {},
    },
  };
}

function taskPart(
  prompt: string,
  metadata?: { sessionId: string },
): Record<string, unknown> {
  return {
    type: "tool",
    tool: "task",
    state: {
      input: { prompt },
      ...(metadata === undefined ? {} : { metadata }),
    },
  };
}

function v2Later(count: number, offset = 0): ContextMessage[] {
  return Array.from({ length: count }, (_, index) =>
    v2Assistant(`later_${offset + index}`, [
      { type: "text", text: `Step ${offset + index}` },
    ]),
  );
}

function v2Synthetic(count: number): ContextMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    type: "synthetic",
    id: `synthetic_${index}`,
    text: `Note ${index}`,
    time: { created: 100 + index },
  }));
}

function failedTaskCall(id: string, prompt: string): AssistantContent {
  return {
    type: "tool",
    id,
    name: "task",
    time: { created: 2, ran: 2 },
    state: {
      status: "error",
      input: { prompt },
      error: { type: "aborted", message: "stopped" },
      metadata: {},
    },
  };
}

function slicedReader(parentMessages: MessageWithParts[]): ContextReader {
  return {
    messages: async (
      sessionID: string,
      _directory: string,
      limit: number,
    ): Promise<unknown> =>
      sessionID === PARENT ? parentMessages.slice(-limit) : [],
    session: async (): Promise<unknown> => undefined,
  };
}

describe("resolveIntent — delegated task window in the parent", () => {
  const rows: Array<{
    name: string;
    parentMessages: MessageWithParts[];
    intentMessages?: number;
    expected: string[];
  }> = [
    {
      name: "keeps a V2 task when the parent has gone on by 8 messages",
      parentMessages: [delegation([subagentPart(TASK)], "task"), ...later(8)],
      expected: [TASK],
    },
    {
      name: "keeps a task at 199 later messages",
      parentMessages: [delegation([subagentPart(TASK)], "task"), ...later(199)],
      expected: [TASK],
    },
    {
      name: "loses a task at 200 later messages",
      parentMessages: [delegation([subagentPart(TASK)], "task"), ...later(200)],
      expected: [],
    },
    {
      name: "keeps a V1 task that names this child far back",
      parentMessages: [
        delegation([taskPart(TASK, { sessionId: CURRENT })], "task"),
        ...later(50),
      ],
      expected: [TASK],
    },
    {
      name: "drops a subtask without a child ID outside the newest 8",
      parentMessages: [
        delegation([{ type: "subtask", prompt: TASK }], "task"),
        ...later(8),
      ],
      expected: [],
    },
    {
      name: "drops a V1 task without a child ID outside the newest 8",
      parentMessages: [delegation([taskPart(TASK)], "task"), ...later(8)],
      expected: [],
    },
    {
      name: "keeps a subtask without a child ID inside the newest 8",
      parentMessages: [
        delegation([{ type: "subtask", prompt: TASK }], "task"),
        ...later(7),
      ],
      expected: [TASK],
    },
    {
      name: "keeps a subtask without a child ID 10 messages back when intentMessages is 12",
      parentMessages: [
        delegation([{ type: "subtask", prompt: TASK }], "task"),
        ...later(10),
      ],
      intentMessages: 12,
      expected: [TASK],
    },
    {
      name: "keeps a subtask without a child ID 3 messages back when intentMessages is 2",
      parentMessages: [
        delegation([{ type: "subtask", prompt: TASK }], "task"),
        ...later(3),
      ],
      intentMessages: 2,
      expected: [TASK],
    },
    {
      name: "never takes a sibling's task from far back",
      parentMessages: [
        delegation(
          [subagentPart(TASK), subagentPart(SIBLING_TASK, "ses_sibling")],
          "task",
        ),
        ...later(50),
      ],
      expected: [TASK],
    },
    {
      name: "keeps the first task and a later follow-up in order",
      parentMessages: [
        delegation([subagentPart(TASK)], "task"),
        ...later(20),
        delegation([subagentFollowUp(FOLLOW_UP)], "follow"),
        ...later(20, 20),
      ],
      expected: [TASK, FOLLOW_UP],
    },
  ];

  test.each(rows)("$name", async (row) => {
    const { parentMessages, intentMessages, expected } = row;
    const reader = slicedReader(parentMessages);
    const result = await resolve(
      reader,
      [],
      lineage("delegated", [
        { sessionID: CURRENT, parentID: PARENT },
        { sessionID: PARENT },
      ]),
      intentMessages,
    );
    expect(result.delegatedTask.map((entry) => entry.text)).toEqual(expected);
    const direct = result.directUserIntent.map((entry) => entry.text);
    expect(direct).not.toContain(TASK);
    expect(direct).not.toContain(SIBLING_TASK);
    expect(direct).not.toContain(FOLLOW_UP);
  });

  test("OpenCode 1 reads the parent once for its task and its user messages", async () => {
    const client = new MockClient();
    const parentMessages: MessageWithParts[] = [
      delegation([taskPart(TASK, { sessionId: CURRENT })], "task"),
      ...later(21, 100),
      ...Array.from({ length: 8 }, (_, index) =>
        user(`pu_${index}`, [text(`Parent goal ${index}`)], 10 + index),
      ),
    ];
    client.messagesImpl = async (
      input: unknown,
    ): Promise<{ data: MessageWithParts[] }> => {
      const limit = (input as { query: { limit: number } }).query.limit;
      return { data: parentMessages.slice(-limit) };
    };
    const reader = createV1ContextReader(client);
    const result = await resolve(
      reader,
      [],
      lineage("delegated", [
        { sessionID: CURRENT, parentID: PARENT },
        { sessionID: PARENT },
      ]),
    );
    expect(result.delegatedTask.map((entry) => entry.text)).toEqual([TASK]);
    expect(client.messageQueries).toHaveLength(1);
    const query = client.messageQueries[0] as {
      path?: { id?: string };
      query?: { limit?: number };
    };
    expect(query.path?.id).toBe(PARENT);
    expect(query.query?.limit).toBe(200);
  });

  test("a parent read that fails leaves the task out and does not throw", async () => {
    const { reader } = fakeReader({ [PARENT]: new Error("unavailable") }, {});
    const result = await resolve(
      reader,
      [],
      lineage("delegated", [
        { sessionID: CURRENT, parentID: PARENT },
        { sessionID: PARENT },
      ]),
    );
    expect(result.delegatedTask).toEqual([]);
    expect(result.reasons).toContain(
      "no delegation subtask located in parent session",
    );
  });
});

const chain = lineage("delegated", [
  { sessionID: CURRENT, parentID: PARENT },
  { sessionID: PARENT },
]);

describe("resolveIntent — OpenCode 2 reads the task with its own reader", () => {
  test.each([
    [199, [TASK]],
    [200, []],
  ])(
    "OpenCode 2 searches 200 messages: %d later ones",
    async (count, expected) => {
      const messages = [
        v2Assistant("own", [subagentCall("own-call", TASK)]),
        ...v2Later(count),
      ];
      const result = await resolve(v2Reader({ [PARENT]: messages }), [], chain);
      expect(result.delegatedTask.map((entry) => entry.text)).toEqual(expected);
    },
  );

  test("OpenCode 2 leaves out an undone turn before it counts the 200", async () => {
    const messages = [
      v2Assistant("own", [subagentCall("own-call", TASK)]),
      ...v2Later(250),
    ];
    const reader = v2Reader(
      { [PARENT]: messages },
      { parent: { revert: { messageID: "later_0" } } },
    );
    const result = await resolve(reader, [], chain);
    expect(result.delegatedTask.map((entry) => entry.text)).toEqual([TASK]);
  });

  test("OpenCode 2 never shows a task that names no subagent", async () => {
    const older = [
      v2Assistant("other", [failedTaskCall("failed", SIBLING_TASK)]),
      ...v2Synthetic(12),
      v2Assistant("own", [subagentCall("own-call", TASK)]),
    ];
    const fromOlder = await resolve(v2Reader({ [PARENT]: older }), [], chain);
    expect(fromOlder.delegatedTask.map((entry) => entry.text)).toEqual([TASK]);

    const newest = [
      v2Assistant("own", [subagentCall("own-call", TASK)]),
      v2Assistant("other", [failedTaskCall("failed", SIBLING_TASK)]),
    ];
    const fromNewest = await resolve(v2Reader({ [PARENT]: newest }), [], chain);
    expect(fromNewest.delegatedTask.map((entry) => entry.text)).toEqual([TASK]);
  });

  test("OpenCode 2 drops a task from an undone turn", async () => {
    const turn: ContextMessage = {
      type: "user",
      id: "turn",
      text: "Go on with the task.",
      time: { created: 20 },
    };
    const messages: ContextMessage[] = [
      v2Assistant("first", [subagentCall("first-call", TASK)]),
      turn,
      v2Assistant("follow", [subagentFollowUpCall("follow-call", FOLLOW_UP)]),
      ...v2Later(12),
    ];
    const undone = await resolve(
      v2Reader(
        { [PARENT]: messages },
        { parent: { revert: { messageID: "turn" } } },
      ),
      [],
      chain,
    );
    expect(undone.delegatedTask.map((entry) => entry.text)).toEqual([TASK]);

    const kept = await resolve(v2Reader({ [PARENT]: messages }), [], chain);
    expect(kept.delegatedTask.map((entry) => entry.text)).toEqual([
      TASK,
      FOLLOW_UP,
    ]);

    const outside = await resolve(
      v2Reader(
        { [PARENT]: messages },
        { parent: { revert: { messageID: "older" } } },
      ),
      [],
      chain,
    );
    expect(outside.delegatedTask).toEqual([]);
  });
});

describe("resolveIntent — several tasks for one subagent", () => {
  test("several tasks that all name this session are marked for the purpose", async () => {
    const named = [
      delegation([taskPart(TASK, { sessionId: CURRENT })], "task"),
      delegation([taskPart(FOLLOW_UP, { sessionId: CURRENT })], "follow"),
    ];
    const both = await resolve(slicedReader(named), [], chain);
    expect(both.delegatedTasksNameSession).toBe(true);

    const mixed = [
      delegation([taskPart(TASK, { sessionId: CURRENT })], "task"),
      delegation([{ type: "subtask", prompt: FOLLOW_UP }], "follow"),
    ];
    const oneUnnamed = await resolve(slicedReader(mixed), [], chain);
    expect(oneUnnamed.delegatedTasksNameSession).toBeUndefined();
  });
});
