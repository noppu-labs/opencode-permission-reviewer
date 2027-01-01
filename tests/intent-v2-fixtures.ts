// V2 test builders: assistant messages, subagent tool calls and a fake host for createV2ContextReader.

import { createV2ContextReader } from "../src/adapters/opencode/v2/context-reader.ts";
import type { ContextMessage } from "../src/adapters/opencode/v2/host-api.ts";
import type { ContextReader } from "../src/modules/context/ports.ts";
import { CURRENT, PARENT } from "./intent-fixtures.ts";

type V2Context = Parameters<typeof createV2ContextReader>[0];

export type AssistantContent = Extract<
  ContextMessage,
  { type: "assistant" }
>["content"][number];

export function v2Assistant(
  id: string,
  content: AssistantContent[],
  created = 10,
): ContextMessage {
  return {
    type: "assistant",
    id,
    agent: "build",
    model: { id: "driver", providerID: "fixture" },
    time: { created },
    content,
  };
}

export function subagentCall(
  id: string,
  prompt: string,
  childID?: string,
  metadata: Record<string, string> = { sessionID: CURRENT },
): AssistantContent {
  return {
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
  };
}

export function subagentFollowUpCall(
  id: string,
  prompt: string,
): AssistantContent {
  return {
    type: "tool",
    id,
    name: "subagent",
    time: { created: 4, ran: 4 },
    state: {
      status: "running",
      input: { agent: "general", description: id, prompt, sessionID: CURRENT },
      metadata: {},
    },
  };
}

/** A fake V2 host with the current session under the parent, and a reader over it. */
export function v2Reader(
  contexts: Record<string, ContextMessage[]>,
  options: { directory?: string; parent?: Record<string, unknown> } = {},
): ContextReader {
  const directory = options.directory ?? "/repo";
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
      ...options.parent,
    },
  };
  const host = {
    session: {
      get: async ({ sessionID }: { sessionID: string }) => sessions[sessionID],
      context: async ({ sessionID }: { sessionID: string }) =>
        contexts[sessionID] ?? [],
    },
  } as unknown as V2Context;
  return createV2ContextReader(host, new AbortController().signal);
}
