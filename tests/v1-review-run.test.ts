import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeCapabilities } from "../src/adapters/opencode/capability-detection.ts";
import { v1ModelError } from "../src/adapters/opencode/transport.ts";
import type {
  ClientResponse,
  RuntimeContext,
} from "../src/adapters/opencode/types.ts";
import { V1ReviewerBackend } from "../src/adapters/opencode/v1/reviewer-backend.ts";
import { TEXT_MODE_RETRY_NOTE } from "../src/adapters/opencode/v1/v1-review-prompt.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import { DEFAULT_RISK_POLICY } from "../src/modules/config/models/config-risk-policy.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import { REVIEWER_SYSTEM_PROMPT } from "../src/modules/context/services/prompt/policy.ts";
import { DECISION_SCHEMA } from "../src/modules/decision/decision-schema.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import {
  config,
  decision,
  defined,
  MockClient,
  request,
  without,
} from "./helpers.ts";

const bases: string[] = [];
afterEach(async () => {
  await Promise.all(
    bases.splice(0).map((base) => rm(base, { recursive: true, force: true })),
  );
});

type Call = [name: string, options: unknown];

function harness(overrides: Partial<ReviewerConfig> = {}): {
  client: MockClient;
  calls: Call[];
  recorded: number[];
  backend: V1ReviewerBackend;
  base: string;
  review: (envelope?: Partial<ReviewEnvelope>) => Promise<{
    result: ReviewExecutionResult;
    envelope: ReviewEnvelope;
  }>;
} {
  const base = mkdtempSync(join(tmpdir(), "reviewer-v1-run-"));
  bases.push(base);
  const client = new MockClient();
  const calls: Call[] = [];
  const recorded: number[] = [];
  const track =
    (name: string) =>
    async (options: unknown): Promise<ClientResponse<unknown>> => {
      calls.push([name, options]);
      return { data: true };
    };
  client.session.abort = track("abort");
  client.session.delete = track("delete");
  client.tool.ids = async (
    options?: unknown,
  ): Promise<ClientResponse<string[]>> => {
    calls.push(["tool.ids", options]);
    return { data: ["bash", "StructuredOutput", "read"] };
  };
  const ctx: RuntimeContext = {
    client,
    capabilities: probeCapabilities(client),
    permissionReply: client.permissionReply,
    directory: "/workspace/operational",
    worktree: "/workspace/operational",
    reviewerDirectoryBase: base,
  };
  const backend = new V1ReviewerBackend(
    ctx,
    config({ model: "fixture/reviewer", variant: "max", ...overrides }),
    () => {},
    (_envelope, ms) => void recorded.push(ms),
  );
  const review = async (
    overridesEnvelope: Partial<ReviewEnvelope> = {},
  ): Promise<{ result: ReviewExecutionResult; envelope: ReviewEnvelope }> => {
    const envelope: ReviewEnvelope = {
      request: request(),
      directory: "/workspace/operational",
      worktree: "/workspace/operational",
      transcript: "Run printf safe",
      intentHistory: "Run printf safe",
      enrichment: "",
      sshAudit: [],
      ...overridesEnvelope,
    };
    const attempt = new ReviewAttempt("generation_fixture", 5000);
    try {
      return { result: await backend.review(envelope, attempt), envelope };
    } finally {
      attempt.close("cancelled");
    }
  };
  return { client, calls, recorded, backend, base, review };
}

test("structured mode sends the exact create, tool and prompt shapes", async () => {
  const run = harness();
  const { result } = await run.review({
    request: request({ patterns: ["printf safe", "x".repeat(200)] }),
  });
  expect(result).toMatchObject({
    kind: "allow",
    reviewSessionID: "ses_review_1",
  });
  expect(JSON.stringify(run.client.creates[0])).toBe(
    JSON.stringify({
      signal: {},
      body: {
        title: `[permission-review] bash: ${`printf safe, ${"x".repeat(200)}`.slice(0, 120)}`,
      },
      query: { directory: run.base },
    }),
  );
  expect(run.calls[0]).toEqual([
    "tool.ids",
    { query: { directory: run.base }, signal: expect.any(AbortSignal) },
  ]);
  const prompt = run.client.prompts[0] as {
    body: { parts: Array<{ text: string }> };
  };
  expect(JSON.stringify(prompt)).toBe(
    JSON.stringify({
      signal: {},
      path: { id: "ses_review_1" },
      query: { directory: run.base },
      body: {
        model: { providerID: "fixture", modelID: "reviewer" },
        variant: "max",
        tools: { "*": false, bash: false, read: false, StructuredOutput: true },
        system: REVIEWER_SYSTEM_PROMPT,
        format: {
          type: "json_schema",
          schema: DECISION_SCHEMA,
          retryCount: 2,
        },
        parts: [
          { type: "text", text: defined(prompt.body.parts[0], "part").text },
        ],
      },
    }),
  );
});

test("text mode keeps a listed StructuredOutput tool disabled in place", async () => {
  const run = harness({ outputFormat: "text" });
  run.client.nextText = JSON.stringify(decision("allow"));
  expect((await run.review()).result.kind).toBe("allow");
  const prompt = run.client.prompts[0] as {
    body: { tools: Record<string, boolean>; format: unknown };
  };
  expect(JSON.stringify(prompt.body.tools)).toBe(
    JSON.stringify({
      "*": false,
      bash: false,
      StructuredOutput: false,
      read: false,
    }),
  );
  expect(prompt.body.format).toEqual({ type: "text" });
});

test("cleanup aborts and then deletes the review session in its isolated location", async () => {
  const run = harness();
  run.client.promptImpl = async (): Promise<
    ClientResponse<Record<string, unknown>>
  > => {
    expect(run.backend.owns("ses_review_1")).toBe(true);
    return { data: { info: { structured: decision("allow") } } };
  };
  await run.review();
  expect(run.backend.owns("ses_review_1")).toBe(false);
  expect(run.calls.slice(1)).toEqual([
    ["abort", { path: { id: "ses_review_1" }, query: { directory: run.base } }],
    [
      "delete",
      { path: { id: "ses_review_1" }, query: { directory: run.base } },
    ],
  ]);
});

test("retained review sessions are aborted but never deleted", async () => {
  const run = harness({ retainReviewSessions: true });
  await run.review();
  expect(run.calls.map(([name]) => name)).toEqual(["tool.ids", "abort"]);
});

test("cleanup failures never change the decision", async () => {
  const run = harness();
  run.client.session.abort = (): Promise<never> =>
    Promise.reject(new Error("abort failed"));
  run.client.session.delete = (): Promise<never> =>
    Promise.reject(new Error("delete failed"));
  expect((await run.review()).result.kind).toBe("allow");
});

test("reviewer time is recorded per prompt, cumulatively across the text retry", async () => {
  const run = harness({ outputFormat: "text" });
  run.client.nextTexts = ["not a decision", JSON.stringify(decision("deny"))];
  let clock = 0;
  const steps = [7, 11];
  const now = spyOn(performance, "now").mockImplementation(() => clock);
  const prompt = run.client.session.prompt;
  run.client.session.prompt = (
    options: unknown,
  ): Promise<ClientResponse<Record<string, unknown>>> => {
    clock += steps.shift() ?? 0;
    return prompt(options);
  };
  const { result } = await run.review().finally(() => now.mockRestore());
  expect(JSON.stringify(result)).toBe(
    JSON.stringify({
      kind: "deny",
      decision: decision("deny"),
      reason: "The action has unsafe unrequested effects.",
      reviewerOutcome: "deny",
      reviewSessionID: "ses_review_1",
      decisionSource: "llm-reviewer",
    }),
  );
  expect(run.recorded).toEqual([7, 7 + 11]);
});

test("a text retry sends only the note and keeps the rest of the prompt body", async () => {
  const run = harness({ outputFormat: "text" });
  run.client.nextTexts = ["not a decision", JSON.stringify(decision("allow"))];
  const { result } = await run.review();
  expect(result.kind).toBe("allow");
  expect(run.client.prompts).toHaveLength(2);
  const bodies = run.client.prompts.map(
    (options) =>
      (
        options as {
          body: {
            system: string;
            model: unknown;
            variant: unknown;
            tools: unknown;
            format: unknown;
            parts: Array<{ type: string; text: string }>;
          };
        }
      ).body,
  );
  const first = defined(bodies[0], "first prompt body");
  const retry = defined(bodies[1], "retry prompt body");
  expect(first.parts).toHaveLength(1);
  expect(defined(first.parts[0], "first part").text).toContain(
    "# Tenant policy",
  );
  expect(retry.parts).toEqual([{ type: "text", text: TEXT_MODE_RETRY_NOTE }]);
  expect(retry.system).toBe(first.system);
  expect(retry.model).toEqual(first.model);
  expect(retry.variant).toBe(first.variant);
  expect(retry.tools).toEqual(first.tools);
  expect(retry.format).toEqual(first.format);
});

test("reviewer time is recorded before an invalid prompt response fails", async () => {
  const run = harness();
  run.client.promptError = "unavailable";
  const { result } = await run.review();
  expect(run.recorded).toHaveLength(1);
  expect(JSON.stringify(result)).toBe(
    JSON.stringify({
      kind: "escalate",
      reason:
        'reviewer backend failed (Error): session.prompt failed: "unavailable"',
      reviewSessionID: "ses_review_1",
      decisionSource: "failure-safe",
      escalationDisposition: "manual",
    }),
  );
});

test("an invalid structured decision escalates with the structured reason", async () => {
  const run = harness();
  run.client.nextStructured = { outcome: "allow" };
  const { result } = await run.review();
  expect(JSON.stringify(result)).toBe(
    JSON.stringify({
      kind: "escalate",
      reason: "Reviewer returned missing or invalid structured output.",
      reviewSessionID: "ses_review_1",
      decisionSource: "failure-safe",
      escalationDisposition: "manual",
    }),
  );
  expect(run.client.prompts).toHaveLength(1);
});

test("a model error is named instead of an unreadable answer", async () => {
  const message = "Cannot connect to API: ECONNREFUSED: Unable to connect.";
  const reason = `reviewer backend failed (Error): The reviewer's model could not answer: ${message}`;
  const policies: Array<{
    riskPolicy: ReviewerConfig["riskPolicy"];
    kind: "deny" | "escalate";
    disposition: "deny" | "manual";
  }> = [
    {
      riskPolicy: { ...DEFAULT_RISK_POLICY, onReviewerFailure: "deny" },
      kind: "deny",
      disposition: "deny",
    },
    {
      riskPolicy: { ...DEFAULT_RISK_POLICY, onInvalidDecision: "deny" },
      kind: "escalate",
      disposition: "manual",
    },
  ];
  for (const outputFormat of ["json_schema", "text"] as const) {
    for (const { riskPolicy, kind, disposition } of policies) {
      const run = harness({ outputFormat, riskPolicy });
      run.client.promptImpl = async (): Promise<
        ClientResponse<Record<string, unknown>>
      > => ({
        data: {
          info: { error: { name: "APIError", data: { message } } },
          parts: [],
        },
      });
      const { result } = await run.review();
      expect(run.client.prompts).toHaveLength(1);
      expect(result.reason).toBe(reason);
      expect(result.kind).toBe(kind);
      expect(result.escalationDisposition).toBe(disposition);
    }
  }
});

test("a provider error on the second text prompt follows reviewerFailure", async () => {
  const run = harness({
    outputFormat: "text",
    riskPolicy: {
      ...DEFAULT_RISK_POLICY,
      onReviewerFailure: "deny",
      onInvalidDecision: "deny",
    },
  });
  let calls = 0;
  run.client.promptImpl = async (): Promise<
    ClientResponse<Record<string, unknown>>
  > => {
    calls += 1;
    if (calls === 1)
      return {
        data: {
          info: {},
          parts: [{ type: "text", text: "not a decision" }],
        },
      };
    return {
      data: {
        info: {
          error: {
            name: "APIError",
            data: { message: "second prompt failed" },
          },
        },
        parts: [],
      },
    };
  };
  const { result } = await run.review();
  expect(run.client.prompts).toHaveLength(2);
  expect(result.kind).toBe("deny");
  expect(result.reason).toContain("second prompt failed");
});

test("an unreadable answer stays one", async () => {
  const cases: Array<{
    name: string;
    outputFormat: ReviewerConfig["outputFormat"];
    prompts: number;
    reason: string;
  }> = [
    {
      name: "StructuredOutputError",
      outputFormat: "json_schema",
      prompts: 1,
      reason: "Reviewer returned missing or invalid structured output.",
    },
    {
      name: "MessageOutputLengthError",
      outputFormat: "json_schema",
      prompts: 1,
      reason: "Reviewer returned missing or invalid structured output.",
    },
    {
      name: "StructuredOutputError",
      outputFormat: "text",
      prompts: 2,
      reason: "Reviewer returned missing, invalid, or unparseable text output.",
    },
  ];
  const policies: ReviewerConfig["riskPolicy"][] = [
    { ...DEFAULT_RISK_POLICY, onInvalidDecision: "deny" },
    { ...DEFAULT_RISK_POLICY, onReviewerFailure: "deny" },
  ];
  for (const { name, outputFormat, prompts, reason } of cases) {
    for (const riskPolicy of policies) {
      const run = harness({ outputFormat, riskPolicy });
      run.client.promptImpl = async (): Promise<
        ClientResponse<Record<string, unknown>>
      > => ({
        data: {
          info: { error: { name, data: { message: "output cut" } } },
          parts: [],
        },
      });
      const { result } = await run.review();
      expect(run.client.prompts).toHaveLength(prompts);
      expect(result.reason).toBe(reason);
      if (riskPolicy.onInvalidDecision === "deny") {
        expect(result.kind).toBe("deny");
        expect(result.escalationDisposition).toBe("deny");
      } else {
        expect(result.kind).toBe("escalate");
        expect(result.escalationDisposition).toBe("manual");
      }
    }
  }
});

test.each([
  {
    name: "data.message",
    response: {
      info: {
        error: {
          name: "APIError",
          message: "top message",
          data: { message: "data message" },
        },
      },
    },
    expected: "data message",
  },
  {
    name: "only message",
    response: {
      info: { error: { name: "APIError", message: "top message" } },
    },
    expected: "top message",
  },
  {
    name: "only name",
    response: { info: { error: { name: "UnknownError" } } },
    expected: "UnknownError",
  },
  {
    name: "an error that is a string",
    response: { info: { error: "server stopped" } },
    expected: "server stopped",
  },
  { name: "none", response: {}, expected: undefined },
])("v1ModelError reads $name", ({ response, expected }) => {
  expect(v1ModelError(response)).toBe(expected);
});

test("a valid answer counts although the reply carries an error", async () => {
  for (const outputFormat of ["json_schema", "text"] as const) {
    const run = harness({ outputFormat });
    run.client.promptImpl = async (): Promise<
      ClientResponse<Record<string, unknown>>
    > => ({
      data: {
        info: {
          error: { name: "APIError", data: { message: "provider warning" } },
          ...(outputFormat === "json_schema"
            ? { structured: decision("allow") }
            : {}),
        },
        parts:
          outputFormat === "text"
            ? [{ type: "text", text: JSON.stringify(decision("allow")) }]
            : [],
      },
    });
    const { result } = await run.review();
    expect(result.kind).toBe("allow");
    expect(run.client.prompts).toHaveLength(1);
  }
});

test("a key in the error text is hidden", async () => {
  const key = `sk-${"a1B2".repeat(10)}`;
  const run = harness();
  run.client.promptImpl = async (): Promise<
    ClientResponse<Record<string, unknown>>
  > => ({
    data: {
      info: {
        error: {
          name: "APIError",
          data: { message: `Incorrect key provided: ${key}.` },
        },
      },
      parts: [],
    },
  });
  const { result } = await run.review();
  expect(result.reason).toBe(
    "reviewer backend failed (Error): The reviewer's model could not answer: Incorrect key provided: [REDACTED:openai].",
  );
  expect(result.reason).not.toContain(key);
});

test("a structured decision without a version is used", async () => {
  const run = harness();
  run.client.nextStructured = without("version");
  const { result } = await run.review();
  expect(result.kind).toBe("allow");
  expect(result.decision?.version).toBe(2);
  expect(run.client.prompts).toHaveLength(1);
});

test.each([
  ["version 1", { ...decision("allow"), version: 1 }],
  ["no outcome", without("outcome")],
])("a structured decision with %s escalates", async (_label, value) => {
  const run = harness();
  run.client.nextStructured = value;
  const { result } = await run.review();
  expect(result.kind).toBe("escalate");
  expect(result.reason).toBe(
    "Reviewer returned missing or invalid structured output.",
  );
  expect(run.client.prompts).toHaveLength(1);
});

const structuredCall = (input: unknown): Record<string, unknown> => ({
  type: "tool",
  tool: "StructuredOutput",
  state: { status: "completed", input },
});

/** A call the host marked as aborted because the provider stream dropped. */
const abortedCall = (input?: unknown): Record<string, unknown> => ({
  type: "tool",
  tool: "StructuredOutput",
  state: { status: "error", input },
});

function answerWithParts(
  client: MockClient,
  structured: unknown,
  parts: unknown[],
): void {
  client.promptImpl = async (): Promise<
    ClientResponse<Record<string, unknown>>
  > => ({ data: { info: { structured }, parts } });
}

/** Answer as V1 does: the calls are in `parts`, only the last one is in `info.structured`. */
function answerWithCalls(
  client: MockClient,
  calls: unknown[],
  ...extraParts: unknown[]
): void {
  answerWithParts(client, calls.at(-1), [
    ...calls.map(structuredCall),
    ...extraParts,
  ]);
}

test.each([
  ["an allow without a version", without("version")],
  ["an allow with version 2", decision("allow")],
])("a deny followed by %s in one step escalates", async (_label, last) => {
  const run = harness();
  answerWithCalls(run.client, [decision("deny"), last]);
  const { result } = await run.review();
  expect(result.kind).toBe("escalate");
  expect(result.reason).toBe(
    "Reviewer returned missing or invalid structured output.",
  );
  expect(run.client.prompts).toHaveLength(1);
});

test.each([
  ["a full deny", decision("deny")],
  ["only an outcome", { outcome: "deny" }],
])(
  "an allow next to an aborted call with %s escalates",
  async (_label, input) => {
    const run = harness();
    answerWithCalls(run.client, [decision("allow")], abortedCall(input));
    expect((await run.review()).result.kind).toBe("escalate");
  },
);

test("two answers next to an aborted empty call in one step escalate", async () => {
  const run = harness();
  answerWithCalls(
    run.client,
    [decision("deny"), decision("allow")],
    abortedCall({}),
  );
  expect((await run.review()).result.kind).toBe("escalate");
});

test("a completed empty call still counts as an answer", async () => {
  const run = harness();
  answerWithCalls(run.client, [{}, decision("allow")]);
  expect((await run.review()).result.kind).toBe("escalate");
});

test.each([
  ["alone", []],
  ["with a text part", [{ type: "text", text: "Done." }]],
  ["with another tool's part", [{ type: "tool", tool: "invalid" }]],
])("one structured call %s is used", async (_label, extraParts) => {
  const run = harness();
  answerWithCalls(run.client, [decision("allow")], ...extraParts);
  const { result } = await run.review();
  expect(result.kind).toBe("allow");
  expect(run.client.prompts).toHaveLength(1);
});

test.each([
  ["an aborted empty call", [abortedCall({})]],
  ["an aborted call without input", [abortedCall()]],
  ["two aborted empty calls", [abortedCall({}), abortedCall({})]],
])("an allow after %s is used", async (_label, aborted) => {
  const run = harness();
  const allow = decision("allow");
  answerWithParts(run.client, allow, [...aborted, structuredCall(allow)]);
  expect((await run.review()).result.kind).toBe("allow");
  expect(run.client.prompts).toHaveLength(1);
});

test("an allow followed by an aborted empty call escalates", async () => {
  const run = harness();
  answerWithCalls(run.client, [decision("allow")], abortedCall({}));
  expect((await run.review()).result.kind).toBe("escalate");
});

test("a text decision without a version needs no retry", async () => {
  const run = harness({ outputFormat: "text" });
  run.client.nextText = JSON.stringify(without("version"));
  const { result } = await run.review();
  expect(result.kind).toBe("allow");
  expect(run.client.prompts).toHaveLength(1);
});

test("a failure before the session exists carries no review session", async () => {
  const run = harness();
  run.client.mcpServers = { fixture: { status: "connected" } };
  const { result } = await run.review();
  expect(JSON.stringify(result)).toBe(
    JSON.stringify({
      kind: "escalate",
      reason:
        "reviewer backend failed (Error): Reviewer isolation location contains MCP servers",
      decisionSource: "failure-safe",
      escalationDisposition: "manual",
    }),
  );
  expect(run.client.creates).toHaveLength(0);
  expect(run.calls).toEqual([]);
});

test.each([
  {
    name: "an incomplete action",
    input: { actionEvidenceComplete: false },
    expected: false,
  },
  { name: "an unset action", input: {}, expected: true },
])("$name keeps its evidence completeness", async ({ input, expected }) => {
  const run = harness();
  const { envelope } = await run.review(input);
  expect(envelope.actionEvidenceComplete).toBe(expected);
});
