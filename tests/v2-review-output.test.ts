import { expect, test } from "bun:test";
import { z } from "zod";
import { resultSchema } from "../src/adapters/opencode/v2/v2-review-pending.ts";
import { DEFAULT_RISK_POLICY } from "../src/modules/config/models/config-risk-policy.ts";
import { DECISION_SCHEMA } from "../src/modules/decision/decision-schema.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import { decision, without } from "./helpers.ts";
import {
  AMBIGUOUS_OUTPUT,
  answer,
  assistantMessage,
  capturesDecision,
  cleanUpV2ReviewFixtures,
  completed,
  completedInterrupted,
  idleMessage,
  incompleteInterrupted,
  noCapture,
  refreshFailed,
  returns,
  reviewUser,
  type StubInput,
  TOOL,
  unreadableAssistant,
  v2ReviewFixture,
} from "./v2-review-fixture.ts";

cleanUpV2ReviewFixtures();

const CORRECTION =
  "\nThe prior response was invalid. Return exactly one valid decision using the requested format.";

const escalation = (reason: string, sessionID: unknown): string =>
  JSON.stringify({
    kind: "escalate",
    reason,
    reviewSessionID: sessionID,
    decisionSource: "failure-safe",
    escalationDisposition: "manual",
  });

const inputsOf = (calls: Array<[string, unknown]>, call: string): unknown[] =>
  calls.filter(([name]) => name === call).map(([, input]) => input);

const promptsOf = (calls: Array<[string, unknown]>): string[] =>
  inputsOf(calls, "session.prompt").map(
    (input) => (input as { text: string }).text,
  );

test("a structured review creates its session and polls it in order", async () => {
  const run = v2ReviewFixture();
  expect((await run.review()).kind).toBe("allow");
  expect(run.calls.map(([name]) => name)).toEqual([
    "mcp.list",
    "plugin.list",
    "mcp.list",
    "model.list",
    "session.create",
    "session.prompt",
    "session.wait",
    "session.context",
    "session.interrupt",
    "session.remove",
    "session.get",
  ]);
  const [created] = inputsOf(run.calls, "session.create") as [{ id: string }];
  const [{ location }] = inputsOf(run.calls, "mcp.list") as [
    { location: unknown },
  ];
  expect(created.id).toMatch(/^ses_[0-9a-f]{32}$/);
  expect(JSON.stringify(created)).toBe(
    JSON.stringify({
      id: created.id,
      title: "Permission review",
      location,
      model: { id: "reviewer", providerID: "fixture", variant: "max" },
      permissions: [
        { action: "*", resource: "*", effect: "deny" },
        { action: TOOL, resource: "*", effect: "allow" },
      ],
    }),
  );
  expect(run.calls.slice(5).map(([, input]) => input)).toEqual([
    { sessionID: created.id, text: promptsOf(run.calls)[0] },
    { sessionID: created.id },
    { sessionID: created.id },
    { sessionID: created.id },
    { sessionID: created.id },
    { sessionID: created.id },
  ]);
});

test("a text review without a variant asks for no tool and no variant", async () => {
  const run = v2ReviewFixture({ outputFormat: "text", variant: "" });
  run.stubs["session.prompt"] = returns({ id: "inbox_review" });
  run.stubs["model.list"] = async (): Promise<unknown> => ({
    data: [{ providerID: "fixture", id: "reviewer", capabilities: {} }],
  });
  run.stubs["session.context"] = async (): Promise<unknown> =>
    answer({ type: "text", text: "not a decision" });
  expect((await run.review()).kind).toBe("escalate");
  const [created] = inputsOf(run.calls, "session.create") as [
    Record<string, unknown>,
  ];
  expect(JSON.stringify(created.model)).toBe(
    JSON.stringify({ id: "reviewer", providerID: "fixture" }),
  );
  expect(created.permissions).toEqual([
    { action: "*", resource: "*", effect: "deny" },
  ]);
  expect(promptsOf(run.calls)).toHaveLength(2);
});

test("text output is the admitted reply's text parts joined by newlines", async () => {
  const run = v2ReviewFixture({ outputFormat: "text" });
  run.stubs["session.prompt"] = returns({ id: "inbox_review" });
  const text = JSON.stringify(decision("deny"));
  const split = (at: number): unknown[] => [
    { type: "assistant", id: "early", content: [{ type: "text", text: "x" }] },
    ...answer(
      { type: "text", text: text.slice(0, at) },
      { type: "tool", id: "call", name: "shell", state: {} },
    ),
    {
      type: "assistant",
      id: "b",
      content: [{ type: "text", text: text.slice(at) }],
    },
  ];
  run.stubs["session.context"] = async (): Promise<unknown> =>
    split(text.indexOf(",") + 1);
  expect((await run.review()).kind).toBe("deny");
  run.stubs["session.context"] = async (): Promise<unknown> =>
    split(text.indexOf("deny") + 2);
  expect((await run.review()).kind).toBe("escalate");
});

const model = (fields: object): unknown => ({
  data: [{ providerID: "fixture", id: "reviewer", ...fields }],
});

test.each([
  {
    name: "a foreign MCP inventory",
    stub: "mcp.list",
    value: (): unknown => ({ location: { directory: "/other" }, data: [] }),
    reason: "Reviewer MCP inventory belongs to another location",
  },
  {
    name: "an MCP server",
    stub: "mcp.list",
    value: (input: Record<string, unknown>): unknown => ({
      location: input.location,
      data: [{ name: "x" }],
    }),
    reason: "Reviewer isolation location contains MCP servers",
  },
  {
    name: "a missing model",
    stub: "model.list",
    value: (): unknown => ({ data: [] }),
    reason: "Reviewer model is unavailable",
  },
  {
    name: "a variantless model",
    stub: "model.list",
    value: (): unknown => model({ capabilities: { tools: true } }),
    reason: 'Reviewer variant "max" is unavailable (model has no variants)',
  },
  {
    name: "a toolless model",
    stub: "model.list",
    value: (): unknown =>
      model({ capabilities: {}, variants: [{ id: "max" }] }),
    reason: "Reviewer model does not support structured tool output",
  },
])("$name fails before the session exists", async ({ stub, value, reason }) => {
  const run = v2ReviewFixture();
  run.stubs[stub] = async (input: StubInput): Promise<unknown> => value(input);
  const result = await run.review();
  expect(inputsOf(run.calls, "session.create")).toEqual([]);
  expect(result.reviewSessionID).toMatch(/^ses_[0-9a-f]{32}$/);
  expect(JSON.stringify(result)).toBe(
    escalation(
      `reviewer session call failed (Error): ${reason}`,
      result.reviewSessionID,
    ),
  );
});

test.each([
  { name: "another session ID", value: { id: "ses_other" } },
  { name: "another location", value: { location: { directory: "/other" } } },
])(
  "a created session with $name fails and is cleaned up",
  async ({ value }) => {
    const run = v2ReviewFixture();
    run.stubs["session.create"] = async (
      input: StubInput,
    ): Promise<unknown> => ({ ...input, ...value });
    const result = await run.review();
    expect(result.reason).toBe(
      "reviewer session call failed (Error): Reviewer session identity or isolation location does not match",
    );
    expect(run.calls.slice(5).map(([name]) => name)).toEqual([
      "session.interrupt",
      "session.remove",
      "session.get",
    ]);
  },
);

test("a structured review without a captured decision is re-prompted twice with a correction", async () => {
  const run = v2ReviewFixture();
  run.stubs["session.prompt"] = returns({ id: "inbox_review" });
  run.stubs["session.context"] = async (): Promise<unknown> => answer();
  const result = await run.review();
  const [first, second, third] = promptsOf(run.calls);
  expect(second).toBe(`${first}${CORRECTION}`);
  expect(third).toBe(`${first}${CORRECTION}${CORRECTION}`);
  expect(promptsOf(run.calls)).toHaveLength(3);
  expect(JSON.stringify(result)).toBe(
    escalation(
      "Reviewer returned missing, invalid, or ambiguous output.",
      result.reviewSessionID,
    ),
  );
});

test("schema retries the host reported as errors still allow the final decision", async () => {
  const run = v2ReviewFixture();
  run.stubs["session.context"] = async (): Promise<unknown> => [
    ...answer(completed(TOOL, "error")),
    { type: "assistant", id: "b", content: [completed(TOOL, "error")] },
    { type: "assistant", id: "c", content: [{ type: "text", text: "ok" }] },
    { type: "assistant", id: "d", content: [completed()] },
  ];
  expect((await run.review()).kind).toBe("allow");
});

const KEY = `sk-${"a1B2".repeat(10)}`;
const hostError = {
  type: "provider.transport",
  message: "ECONNREFUSED: Unable to connect.",
};
const failedReply = (error: Record<string, unknown> = hostError): unknown[] => [
  { type: "user", id: "inbox_review", text: "evidence" },
  {
    type: "assistant",
    id: "reply",
    content: [],
    finish: "error",
    error,
  },
];
const idleTurn = (
  outcome: "succeeded" | "failed" | "interrupted",
  error?: Record<string, unknown>,
): unknown[] => [
  { type: "user", id: "inbox_review", text: "evidence" },
  {
    type: "idle",
    id: "turn",
    outcome,
    ...(error === undefined ? {} : { error }),
  },
];
const unreadableTurn = (type: string, outcome: string): unknown[] => {
  const error = { type, message: "unreadable output" };
  return [
    { type: "user", id: "inbox_review", text: "evidence" },
    {
      type: "assistant",
      id: "reply",
      content: [],
      finish: "error",
      error,
    },
    { type: "idle", id: "turn", outcome, error },
  ];
};

test.each(["json_schema", "text"] as const)(
  "a turn that ended with a host error is not repeated (%s)",
  async (outputFormat) => {
    const run = v2ReviewFixture({ outputFormat });
    run.stubs["session.prompt"] = returns({ id: "inbox_review" });
    run.stubs["session.context"] = returns(failedReply());
    const result = await run.review();
    expect(promptsOf(run.calls)).toHaveLength(1);
    expect(result.kind).toBe("escalate");
    expect(result.reason).toBe(
      "reviewer session call failed (Error): The reviewer's model could not answer: ECONNREFUSED: Unable to connect.",
    );
  },
);

test("a host error follows onReviewerFailure, not onInvalidDecision", async () => {
  const outcome = async (
    policy: Partial<typeof DEFAULT_RISK_POLICY>,
  ): Promise<string> => {
    const run = v2ReviewFixture({
      riskPolicy: { ...DEFAULT_RISK_POLICY, ...policy },
    });
    run.stubs["session.prompt"] = returns({ id: "inbox_review" });
    run.stubs["session.context"] = returns(failedReply());
    const result = await run.review();
    expect(promptsOf(run.calls)).toHaveLength(1);
    return result.kind;
  };
  expect(await outcome({ onReviewerFailure: "deny" })).toBe("deny");
  expect(await outcome({ onInvalidDecision: "deny" })).toBe("escalate");
});

test("a provider's error text reaches the reason without its key", async () => {
  const run = v2ReviewFixture();
  run.stubs["session.prompt"] = returns({ id: "inbox_review" });
  run.stubs["session.context"] = returns(
    failedReply({
      type: "provider.auth",
      message: `Incorrect key provided: ${KEY}.`,
      status: 401,
      response: { body: KEY },
    }),
  );
  const result = await run.review();
  expect(result.reason).toBe(
    "reviewer session call failed (Error): The reviewer's model could not answer: Incorrect key provided: [REDACTED:openai].",
  );
});

test.each([
  {
    name: "a follow-up message",
    context: [
      { type: "user", id: "inbox_review", text: "evidence" },
      { type: "assistant", id: "reply", content: [completed()] },
      {
        type: "assistant",
        id: "followup",
        content: [],
        finish: "error",
        error: hostError,
      },
    ],
  },
  {
    name: "the decision message",
    context: [
      { type: "user", id: "inbox_review", text: "evidence" },
      {
        type: "assistant",
        id: "reply",
        content: [completed()],
        finish: "error",
        error: hostError,
      },
    ],
  },
])(
  "a captured decision counts although the turn ended with an error ($name)",
  async ({ context }) => {
    const run = v2ReviewFixture();
    run.stubs["session.context"] = returns(context);
    const result = await run.review();
    expect(result.kind).toBe("allow");
    expect(promptsOf(run.calls)).toHaveLength(1);
  },
);

test("an unreadable answer after a failed step is still repeated", async () => {
  const run = v2ReviewFixture();
  run.stubs["session.prompt"] = returns({ id: "inbox_review" });
  run.stubs["session.context"] = returns([
    { type: "user", id: "inbox_review", text: "evidence" },
    {
      type: "assistant",
      id: "failed",
      content: [],
      finish: "error",
      error: hostError,
    },
    {
      type: "assistant",
      id: "reply",
      content: [{ type: "text", text: "not a decision" }],
    },
  ]);
  const result = await run.review();
  expect(promptsOf(run.calls)).toHaveLength(3);
  expect(result.reason).toBe(
    "Reviewer returned missing, invalid, or ambiguous output.",
  );
});

test.each(["json_schema", "text"] as const)(
  "a failed idle with an error is a reviewer failure (%s)",
  async (outputFormat) => {
    const run = v2ReviewFixture({ outputFormat });
    run.stubs["session.prompt"] = returns({ id: "inbox_review" });
    run.stubs["session.context"] = returns(
      idleTurn("failed", {
        type: "provider.auth",
        message: "Token refresh failed",
      }),
    );
    const result = await run.review();
    expect(promptsOf(run.calls)).toHaveLength(1);
    expect(result.kind).toBe("escalate");
    expect(result.reason).toBe(
      "reviewer session call failed (Error): The reviewer's model could not answer: Token refresh failed",
    );
  },
);

test("a failed idle's error follows onReviewerFailure", async () => {
  const run = v2ReviewFixture({
    riskPolicy: { ...DEFAULT_RISK_POLICY, onReviewerFailure: "deny" },
  });
  run.stubs["session.prompt"] = returns({ id: "inbox_review" });
  run.stubs["session.context"] = returns(
    idleTurn("failed", {
      type: "provider.auth",
      message: "Token refresh failed",
    }),
  );
  const result = await run.review();
  expect(promptsOf(run.calls)).toHaveLength(1);
  expect(result.kind).toBe("deny");
});

test("a failed idle's error text reaches the reason without its key", async () => {
  const run = v2ReviewFixture();
  run.stubs["session.prompt"] = returns({ id: "inbox_review" });
  run.stubs["session.context"] = returns(
    idleTurn("failed", {
      type: "provider.auth",
      message: `Incorrect key provided: ${KEY}.`,
    }),
  );
  const result = await run.review();
  expect(result.reason).toBe(
    "reviewer session call failed (Error): The reviewer's model could not answer: Incorrect key provided: [REDACTED:openai].",
  );
});

test.each([
  { outcome: "failed" as const },
  { outcome: "interrupted" as const },
])(
  "an idle with outcome $outcome and no error is a reviewer failure",
  async ({ outcome }) => {
    const run = v2ReviewFixture();
    run.stubs["session.prompt"] = returns({ id: "inbox_review" });
    run.stubs["session.context"] = returns(idleTurn(outcome));
    const result = await run.review();
    expect(promptsOf(run.calls)).toHaveLength(1);
    expect(result.kind).toBe("escalate");
    expect(result.reason).toEndWith(
      `The reviewer's model could not answer: turn ${outcome}`,
    );
  },
);

async function checkTurn(messages: unknown[], reason: string): Promise<void> {
  const run = v2ReviewFixture();
  run.stubs["session.prompt"] = noCapture;
  run.stubs["session.context"] = returns(messages);
  const result = await run.review();
  expect(promptsOf(run.calls)).toHaveLength(1);
  expect(result.reason).toEndWith(
    `The reviewer's model could not answer: ${reason}`,
  );
}
test.each([
  [
    "an unreadable assistant error before an interrupted idle",
    [reviewUser, unreadableAssistant, idleMessage("interrupted")],
    "turn interrupted",
  ],
  [
    "a failed idle's error after an unreadable assistant error",
    [reviewUser, unreadableAssistant, refreshFailed],
    "Token refresh failed",
  ],
  ["a failed idle without its prompt", [idleMessage("failed")], "turn failed"],
])("%s is a reviewer failure", (_name, messages, reason) =>
  checkTurn(messages, reason),
);

test.each(["output-limit", "empty-response"])(
  "a failed idle with %s after a completed assistant message is retried",
  async (type) => {
    const run = v2ReviewFixture();
    run.stubs["session.prompt"] = noCapture;
    run.stubs["session.context"] = returns([
      reviewUser,
      assistantMessage(),
      idleMessage("failed", { type, message: "unreadable output" }),
    ]);
    const result = await run.review();
    expect(promptsOf(run.calls)).toHaveLength(3);
    expect(result.reason).toBe(AMBIGUOUS_OUTPUT);
  },
);

const UNREADABLE_TYPES = [
  "provider.invalid-output",
  "tool.result-missing",
  "output-limit",
  "empty-response",
] as const;

test.each(UNREADABLE_TYPES)(
  "a succeeded idle after an unreadable answer is retried (%s)",
  async (type) => {
    const run = v2ReviewFixture();
    run.stubs["session.prompt"] = returns({ id: "inbox_review" });
    run.stubs["session.context"] = returns(unreadableTurn(type, "succeeded"));
    const result = await run.review();
    expect(promptsOf(run.calls)).toHaveLength(3);
    expect(result.reason).toBe(
      "Reviewer returned missing, invalid, or ambiguous output.",
    );
  },
);

test.each(
  UNREADABLE_TYPES.flatMap((type) =>
    (["json_schema", "text"] as const).map((outputFormat) => ({
      type,
      outputFormat,
      prompts: outputFormat === "json_schema" ? 3 : 2,
    })),
  ),
)(
  "an unreadable answer with a failed idle behind it is retried ($type, $outputFormat)",
  async ({ type, outputFormat, prompts }) => {
    const run = v2ReviewFixture({ outputFormat });
    run.stubs["session.prompt"] = returns({ id: "inbox_review" });
    run.stubs["session.context"] = returns(unreadableTurn(type, "failed"));
    const result = await run.review();
    expect(promptsOf(run.calls)).toHaveLength(prompts);
    expect(result.reason).toBe(
      "Reviewer returned missing, invalid, or ambiguous output.",
    );
  },
);

test("an unreadable answer follows onInvalidDecision, not onReviewerFailure", async () => {
  const outcome = async (
    policy: Partial<typeof DEFAULT_RISK_POLICY>,
  ): Promise<string> => {
    const run = v2ReviewFixture({
      riskPolicy: { ...DEFAULT_RISK_POLICY, ...policy },
    });
    run.stubs["session.prompt"] = returns({ id: "inbox_review" });
    run.stubs["session.context"] = returns(
      unreadableTurn("provider.invalid-output", "failed"),
    );
    const result = await run.review();
    expect(promptsOf(run.calls)).toHaveLength(3);
    return result.kind;
  };
  expect(await outcome({ onInvalidDecision: "deny" })).toBe("deny");
  expect(await outcome({ onReviewerFailure: "deny" })).toBe("escalate");
});

test.each([
  { type: "aborted", message: "The turn was aborted" },
  { type: "provider.rate-limit", message: "Rate limit exceeded" },
  { type: "provider.no-route", message: "No route for the model" },
  { type: "provider.invented", message: "Unexpected error" },
])(
  "$type on an assistant message is a reviewer failure",
  async ({ type, message }) => {
    const run = v2ReviewFixture();
    run.stubs["session.prompt"] = returns({ id: "inbox_review" });
    run.stubs["session.context"] = returns(failedReply({ type, message }));
    const result = await run.review();
    expect(promptsOf(run.calls)).toHaveLength(1);
    expect(result.kind).toBe("escalate");
    expect(result.reason).toBe(
      `reviewer session call failed (Error): The reviewer's model could not answer: ${message}`,
    );
  },
);

test("a captured allow stands before a failed idle with an error", async () => {
  const run = v2ReviewFixture();
  run.stubs["session.context"] = returns([
    { type: "user", id: "inbox_review", text: "evidence" },
    { type: "assistant", id: "reply", content: [completed()] },
    { type: "idle", id: "turn", outcome: "failed", error: hostError },
  ]);
  const result = await run.review();
  expect(result.kind).toBe("allow");
  expect(promptsOf(run.calls)).toHaveLength(1);
});

test.each([
  ["an incomplete denial", "deny", incompleteInterrupted, "deny"],
  ["an incomplete allow", "allow", incompleteInterrupted, "escalate"],
  ["a completed allow", "allow", completedInterrupted, "allow"],
  ["a completed deny", "deny", completedInterrupted, "deny"],
] as const)(
  "%s is decided by the tool call",
  async (_name, outcome, context, kind) => {
    const run = v2ReviewFixture();
    run.stubs["session.prompt"] = capturesDecision(run, outcome);
    run.stubs["session.context"] = returns(context);
    const result = await run.review();
    expect(result.kind).toBe(kind);
    expect(result.reason).toBe(
      kind === "escalate" ? AMBIGUOUS_OUTPUT : decision(outcome).rationale,
    );
    expect(promptsOf(run.calls)).toHaveLength(1);
  },
);

test.each([
  { policy: { onInvalidDecision: "deny" as const }, kind: "deny" },
  { policy: { onReviewerFailure: "deny" as const }, kind: "escalate" },
])(
  "an ambiguous answer with a provider error follows onInvalidDecision ($kind)",
  async ({ policy, kind }) => {
    const run = v2ReviewFixture({
      riskPolicy: { ...DEFAULT_RISK_POLICY, ...policy },
    });
    run.stubs["session.prompt"] = async (
      input: StubInput,
    ): Promise<unknown> => {
      const event = { sessionID: `${input.sessionID}` };
      await run.host.tool.execute(decision("allow"), event);
      await run.host.tool.execute(decision("deny"), event).catch(() => {});
      return { id: "inbox_review" };
    };
    run.stubs["session.context"] = returns(failedReply());
    const result = await run.review();
    expect(promptsOf(run.calls)).toHaveLength(1);
    expect(result.kind).toBe(kind);
    expect(result.reason).toBe(
      "Reviewer returned missing, invalid, or ambiguous output.",
    );
  },
);

const failed = completed(TOOL, "error");
const replies = (...messages: unknown[][]): unknown[] => [
  { type: "user", id: "inbox_review", text: "evidence" },
  ...messages.map((content, index) => ({
    type: "assistant",
    id: `reply_${index}`,
    content,
  })),
];

test.each([
  {
    name: "two tool calls in one message",
    context: replies([failed, completed()]),
  },
  {
    name: "four tool calls",
    context: replies([failed], [failed], [failed], [completed()]),
  },
  {
    name: "an earlier completed call",
    context: replies([completed()], [completed()]),
  },
  {
    name: "an earlier call to another tool",
    context: replies([completed("shell", "error")], [completed()]),
  },
  {
    name: "a final call to another tool",
    context: replies([completed("shell")]),
  },
  { name: "a final call that failed", context: replies([failed]) },
  { name: "no admitted message", context: replies([completed()]).slice(1) },
])(
  "a captured decision with $name is ambiguous and never retried",
  async ({ context }) => {
    const run = v2ReviewFixture();
    run.stubs["session.context"] = async (): Promise<unknown> => context;
    const result = await run.review();
    expect(promptsOf(run.calls)).toHaveLength(1);
    expect(result.reason).toBe(
      "Reviewer returned missing, invalid, or ambiguous output.",
    );
  },
);

test("two captured decisions are ambiguous", async () => {
  const run = v2ReviewFixture();
  run.stubs["session.prompt"] = async (input: StubInput): Promise<unknown> => {
    const event = { sessionID: `${input.sessionID}` };
    await run.host.tool.execute(decision("allow"), event);
    await run.host.tool.execute(decision("allow"), event).catch(() => {});
    return { id: "inbox_review" };
  };
  expect((await run.review()).reason).toBe(
    "Reviewer returned missing, invalid, or ambiguous output.",
  );
  expect(promptsOf(run.calls)).toHaveLength(1);
});

test("a structured decision without a version is used", async () => {
  const run = v2ReviewFixture();
  run.stubs["session.prompt"] = async (input: StubInput): Promise<unknown> => {
    await run.host.tool.execute(run.host.tool.input.parse(without("version")), {
      sessionID: `${input.sessionID}`,
    });
    return { id: "inbox_review" };
  };
  const result = await run.review();
  expect(result.kind).toBe("allow");
  expect(result.decision?.version).toBe(2);
  expect(promptsOf(run.calls)).toHaveLength(1);
});

test.each([
  ["version 1", { ...decision("allow"), version: 1 }],
  ["version as a string", { ...decision("allow"), version: "2" }],
  ["a null version", { ...decision("allow"), version: null }],
  ["no outcome", without("outcome")],
  ["an extra key", { ...decision("allow"), extra: "x" }],
])("the decision tool rejects %s", async (_label, value) => {
  const run = v2ReviewFixture();
  let thrown: unknown;
  run.stubs["session.prompt"] = async (input: StubInput): Promise<unknown> => {
    let parsed: unknown;
    try {
      parsed = run.host.tool.input.parse(value);
    } catch (error) {
      thrown = error;
      return { id: "inbox_review" };
    }
    await run.host.tool.execute(parsed, { sessionID: `${input.sessionID}` });
    return { id: "inbox_review" };
  };
  const result = await run.review();
  expect(result.kind).toBe("escalate");
  expect(thrown).toBeDefined();
});

test("the decision tool requires the same fields as DECISION_SCHEMA", () => {
  expect(new Set(z.toJSONSchema(resultSchema).required)).toEqual(
    new Set(DECISION_SCHEMA.required),
  );
});

test("two decisions, one without a version, are ambiguous", async () => {
  const run = v2ReviewFixture();
  run.stubs["session.prompt"] = async (input: StubInput): Promise<unknown> => {
    const event = { sessionID: `${input.sessionID}` };
    await run.host.tool.execute(
      run.host.tool.input.parse(without("version")),
      event,
    );
    await run.host.tool
      .execute(run.host.tool.input.parse(decision("deny")), event)
      .catch(() => {});
    return { id: "inbox_review" };
  };
  const result = await run.review();
  expect(result.kind).toBe("escalate");
  expect(result.reason).toBe(
    "Reviewer returned missing, invalid, or ambiguous output.",
  );
  expect(promptsOf(run.calls)).toHaveLength(1);
});

test("a text decision without a version is used", async () => {
  const run = v2ReviewFixture({ outputFormat: "text" });
  run.stubs["session.prompt"] = returns({ id: "inbox_review" });
  run.stubs["session.context"] = async (): Promise<unknown> =>
    answer({ type: "text", text: JSON.stringify(without("version")) });
  const result = await run.review();
  expect(result.kind).toBe("allow");
  expect(promptsOf(run.calls)).toHaveLength(1);
});

test("an attempt that ends while the reviewer runs fails the review", async () => {
  let ended = false;
  let checks = 0;
  const now = (): number => Date.now() + Number(ended && checks++ > 0) * 1e9;
  const attempt = new ReviewAttempt("generation_fixture", 5000, now);
  const run = v2ReviewFixture();
  run.stubs["session.wait"] = async (): Promise<unknown> => {
    ended = true;
    return undefined;
  };
  const result = await run.review(attempt);
  expect(result.reason).toBe(
    "reviewer session call failed (Error): Review no longer active",
  );
  expect(run.calls.map(([name]) => name)).not.toContain("session.context");
  attempt.close("cancelled");
});
