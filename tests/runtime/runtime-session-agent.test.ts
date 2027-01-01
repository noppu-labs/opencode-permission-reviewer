import { beforeAll, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import type { ClientResponse } from "../../src/adapters/opencode/types.ts";
import { request } from "../helpers.ts";
import {
  A,
  lastAudit,
  promptBody,
  promptModel,
  setup,
} from "./runtime-session-model-fixture.ts";

const UNKNOWN = `This session's model is not known, so nothing reviewed this request. Write a message in your session, or set "model" in ~/.config/opencode/permission-reviewer.jsonc and restart OpenCode.`;

beforeAll(async () => {
  await mkdir("/tmp/opencode", { recursive: true });
});

test("a V1 root session with a subagent agent asks the not known question and makes no review session", async () => {
  const { client, harness, agents } = setup({
    sessions: { ses_main: { model: A, agent: "general" } },
    agents: [{ name: "general", mode: "subagent" }],
  });
  const result = await harness.runtime.process(request());
  expect(result).toMatchObject({
    kind: "escalate",
    reason: UNKNOWN,
    decisionSource: "failure-safe",
  });
  expect(client.prompts).toHaveLength(0);
  expect(client.creates).toHaveLength(0);
  expect(lastAudit(harness)).not.toHaveProperty("reviewerModel");
  expect(agents()).toBe(1);
});

test("a V1 root session with a primary agent is reviewed by the session's model", async () => {
  const { client, harness, agents } = setup({
    sessions: { ses_main: { model: A, agent: "build" } },
    agents: [{ name: "build", mode: "primary" }],
  });
  const result = await harness.runtime.process(request());
  expect(result.kind).toBe("allow");
  expect(promptModel(client)).toBe(A);
  expect(lastAudit(harness)?.reviewerModel).toBe(A);
  expect(agents()).toBe(1);
});

test("a V1 followed model whose ID starts with a slash is asked and recorded in the audit", async () => {
  const model = "llamacpp//models/q.gguf";
  const { client, harness } = setup({
    model,
    specs: [{ model, tools: true, variants: ["low", "high", "max"] }],
  });
  const result = await harness.runtime.process(request());
  expect(result.kind).toBe("allow");
  expect(promptBody(client).model).toEqual({
    providerID: "llamacpp",
    modelID: "/models/q.gguf",
  });
  expect(lastAudit(harness)?.reviewerModel).toBe(model);
});

test("a V1 agent list that never answers ends as the not known question within the lookup limit", async () => {
  const { client, harness } = setup({
    sessions: { ses_main: { model: A, agent: "build" } },
    agents: [{ name: "build", mode: "primary" }],
    overrides: { reviewBudgetMs: 1_200 },
  });
  let agentCalls = 0;
  Object.assign(client, {
    app: {
      agents: (): Promise<ClientResponse<unknown>> => {
        agentCalls += 1;
        return new Promise(() => {});
      },
    },
  });
  const started = performance.now();
  const result = await harness.runtime.process(request());
  expect(result).toMatchObject({
    kind: "escalate",
    reason: UNKNOWN,
    decisionSource: "failure-safe",
  });
  expect(client.prompts).toHaveLength(0);
  expect(client.creates).toHaveLength(0);
  expect(agentCalls).toBe(1);
  expect(performance.now() - started).toBeLessThan(2_000);
});
