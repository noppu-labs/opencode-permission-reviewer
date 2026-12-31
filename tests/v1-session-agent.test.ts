import { expect, test } from "bun:test";
import type { ClientResponse } from "../src/adapters/opencode/types.ts";
import { createV1SessionModelReader } from "../src/adapters/opencode/v1/session-model-reader.ts";
import {
  mainSessionModel,
  type SessionStart,
} from "../src/modules/review/services/main-session-model.ts";
import { MockClient } from "./helpers.ts";

const signal: AbortSignal = new AbortController().signal;

function withSession(
  payload: Record<string, unknown>,
  agents?: (options: unknown) => Promise<ClientResponse<unknown>>,
): MockClient {
  const client = new MockClient();
  client.session.get = async (): Promise<ClientResponse<unknown>> => ({
    data: payload,
  });
  if (agents !== undefined) Object.assign(client, { app: { agents } });
  return client;
}

function agent(name: string, mode: string): Record<string, unknown> {
  return { name, mode };
}

test.each([
  ["missing", {}],
  ["not text", { agent: 7 }],
  ["empty", { agent: "" }],
])(
  "V1 startedBy with a %s agent is user and asks for no agent list",
  async (_name, fields) => {
    let agentsCalls = 0;
    const client = withSession(
      { id: "ses_main", ...fields },
      async (): Promise<ClientResponse<unknown>> => {
        agentsCalls += 1;
        return { data: [agent("general", "subagent")] };
      },
    );
    const reader = createV1SessionModelReader(client, "/workspace", signal);
    expect(await reader.startedBy("ses_main")).toEqual({ by: "user" });
    expect(agentsCalls).toBe(0);
  },
);

test.each<[string, string, SessionStart]>([
  ["subagent", "subagent", { by: "unknown" }],
  ["primary", "primary", { by: "user" }],
  ["all", "all", { by: "user" }],
])(
  "V1 startedBy with a stored agent of mode %s",
  async (_name, mode, expected) => {
    const client = withSession(
      { id: "ses_main", agent: "general" },
      async () => ({
        data: [agent("general", mode)],
      }),
    );
    const reader = createV1SessionModelReader(client, "/workspace", signal);
    expect(await reader.startedBy("ses_main")).toEqual(expected);
  },
);

test.each<[string, () => ClientResponse<unknown>]>([
  [
    "not in the list",
    (): ClientResponse<unknown> => ({ data: [agent("build", "primary")] }),
  ],
  [
    "a list that is not an array",
    (): ClientResponse<unknown> => ({ data: { name: "general" } }),
  ],
  [
    "an error response",
    (): ClientResponse<unknown> => ({ error: { message: "failed" } }),
  ],
  [
    "a malformed entry",
    (): ClientResponse<unknown> => ({ data: [null, { name: "general" }] }),
  ],
])("V1 startedBy with %s is unknown", async (_name, answer) => {
  const client = withSession(
    { id: "ses_main", agent: "general" },
    async (): Promise<ClientResponse<unknown>> => answer(),
  );
  const reader = createV1SessionModelReader(client, "/workspace", signal);
  expect(await reader.startedBy("ses_main")).toEqual({ by: "unknown" });
});

test("V1 startedBy without app.agents is unknown for a stored agent", async () => {
  const client = withSession({ id: "ses_main", agent: "general" });
  const reader = createV1SessionModelReader(client, "/workspace", signal);
  expect(await reader.startedBy("ses_main")).toEqual({ by: "unknown" });
});

test("V1 startedBy with a rejected agent list is unknown", async () => {
  const client = withSession(
    { id: "ses_main", agent: "general" },
    async (): Promise<ClientResponse<unknown>> => {
      throw new Error("agent list failed");
    },
  );
  const reader = createV1SessionModelReader(client, "/workspace", signal);
  expect(await reader.startedBy("ses_main")).toEqual({ by: "unknown" });
});

test("V1 startedBy calls the agent list with the client object as this, the directory and signal", async () => {
  const controller = new AbortController();
  const calls: unknown[] = [];
  let self: unknown;
  const app = {
    agents: async function (
      this: unknown,
      options: unknown,
    ): Promise<ClientResponse<unknown>> {
      self = this;
      calls.push(options);
      return { data: [agent("build", "primary")] };
    },
  };
  const client = withSession({ id: "ses_main", agent: "build" }, app.agents);
  Object.assign(client, { app });
  const reader = createV1SessionModelReader(
    client,
    "/workspace",
    controller.signal,
  );
  expect(await reader.startedBy("ses_main")).toEqual({ by: "user" });
  expect(self).toBe(app);
  expect(calls).toEqual([
    { query: { directory: "/workspace" }, signal: controller.signal },
  ]);
});

test("V1 startedBy of a session with a parent is unknown and asks for no agent list", async () => {
  let agentsCalls = 0;
  const client = withSession(
    { id: "ses_child", parentID: "ses_main", agent: "general" },
    async (): Promise<ClientResponse<unknown>> => {
      agentsCalls += 1;
      return { data: [agent("general", "subagent")] };
    },
  );
  const reader = createV1SessionModelReader(client, "/workspace", signal);
  expect(await reader.startedBy("ses_child")).toEqual({ by: "unknown" });
  expect(agentsCalls).toBe(0);
});

test("V1 startedBy of a session with a parent does not wait for an agent list that never answers", async () => {
  const client = withSession(
    { id: "ses_child", parentID: "ses_main", agent: "general" },
    () => new Promise<ClientResponse<unknown>>(() => {}),
  );
  const reader = createV1SessionModelReader(client, "/workspace", signal);
  expect(await reader.startedBy("ses_child")).toEqual({ by: "unknown" });
});

test("V1 reader shares one session.get for session and startedBy and asks the agent list once per lookup", async () => {
  let gets = 0;
  let agentCalls = 0;
  const model = "fixture/model-a";
  const client = new MockClient();
  client.session.get = async (): Promise<ClientResponse<unknown>> => {
    gets += 1;
    return {
      data: {
        id: "ses_main",
        agent: "build",
        model: { providerID: "fixture", id: "model-a" },
      },
    };
  };
  Object.assign(client, {
    app: {
      agents: async (): Promise<ClientResponse<unknown>> => {
        agentCalls += 1;
        return { data: [agent("build", "primary")] };
      },
    },
  });
  const reader = createV1SessionModelReader(client, "/workspace", signal);
  expect(await reader.session("ses_main")).toEqual({ model });
  expect(await mainSessionModel(reader, "ses_main")).toBe(model);
  expect(gets).toBe(1);
  expect(agentCalls).toBe(1);
});
