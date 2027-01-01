import { expect, test } from "bun:test";
import { createV2ReviewerBackend } from "../src/adapters/opencode/v2/backend-factory.ts";
import type { Context } from "../src/adapters/opencode/v2/server-state.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import {
  MODEL_DEFAULT_VARIANT,
  type ReviewerConfig,
  SESSION_MODEL,
} from "../src/kernel/reviewer-config.ts";
import { resolveConfig } from "../src/modules/config/services/config.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import {
  countChars,
  NOT_COMPARED_WARNING,
} from "../src/modules/decision/whole-prompt.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import { config, decision, request } from "./helpers.ts";
import {
  cleanUpV2ReviewFixtures,
  completed,
  type StubInput,
  scratchBase,
  TOOL,
  type V2ReviewFixture,
  v2ReviewFixture,
} from "./v2-review-fixture.ts";
import {
  A,
  B,
  catalogModels,
  type V2Harness,
  v2Harness,
} from "./v2-session-model-fixture.ts";
import {
  expectQuestion,
  failTokens,
  type Outcome,
  type OutputFormat,
  PADDED_TABLE_40_TOKENS,
  paddedTable,
  wholePromptCases,
} from "./whole-prompt-cases.ts";

cleanUpV2ReviewFixtures();

type ContextEvent = Parameters<V2ReviewFixture["host"]["context"]>[0];

const contextEvent = (sessionID: string): ContextEvent => ({
  sessionID,
  system: [],
  messages: [],
  tools: { [TOOL]: {} },
});

interface TextPart {
  text: string;
}

interface UserMessage {
  content: TextPart[];
}

function countedLength(event: ContextEvent): number {
  const system = event.system as TextPart[];
  const messages = event.messages as UserMessage[];
  return (
    system.reduce((sum, part) => sum + countChars(part.text), 0) +
    messages.reduce(
      (total, message) =>
        total +
        message.content.reduce((sum, part) => sum + countChars(part.text), 0),
      0,
    )
  );
}

async function contextStep(
  run: V2ReviewFixture,
  sessionID: string,
): Promise<number> {
  const event = contextEvent(sessionID);
  await run.host.context(event);
  return countedLength(event);
}

function assistantReply(
  outputFormat: OutputFormat,
  outcome: Outcome,
  tokens: unknown,
): Record<string, unknown> {
  return {
    type: "assistant",
    id: "reply",
    content:
      outputFormat === "text"
        ? [{ type: "text", text: JSON.stringify(decision(outcome)) }]
        : [completed()],
    tokens,
  };
}

interface DecisionRunOptions {
  overrides?: Partial<ReviewerConfig>;
  extra?: Record<string, unknown>[];
}

function decisionRun(
  outputFormat: OutputFormat,
  outcome: Outcome,
  tokensFor: (sent: number) => unknown,
  { overrides = {}, extra = [] }: DecisionRunOptions = {},
): V2ReviewFixture {
  const run = v2ReviewFixture({ outputFormat, ...overrides });
  let sent = 0;
  run.stubs["session.prompt"] = async (input: StubInput): Promise<unknown> => {
    const sessionID = `${input.sessionID}`;
    sent = await contextStep(run, sessionID);
    if (outputFormat === "json_schema")
      await run.host.tool.execute(decision(outcome), { sessionID });
    return { id: "inbox_review" };
  };
  run.stubs["session.context"] = async (): Promise<unknown> => [
    { type: "user", id: "inbox_review", text: "evidence" },
    assistantReply(outputFormat, outcome, tokensFor(sent)),
    ...extra,
  ];
  return run;
}

const promptCount = (run: V2ReviewFixture): number =>
  run.calls.filter(([name]) => name === "session.prompt").length;

wholePromptCases((outputFormat, outcome, tokensFor, overrides = {}) => {
  const run = decisionRun(outputFormat, outcome, tokensFor, { overrides });
  return { review: () => run.review(), promptCount: () => promptCount(run) };
});

async function reviewWithEnvelope(
  run: V2ReviewFixture,
  envelope: ReviewEnvelope,
  tokens: unknown,
): Promise<ReviewExecutionResult> {
  run.stubs["session.prompt"] = async (input: StubInput): Promise<unknown> => {
    await contextStep(run, `${input.sessionID}`);
    return { id: "inbox_review" };
  };
  run.stubs["session.context"] = async (): Promise<unknown> => [
    { type: "user", id: "inbox_review", text: "evidence" },
    {
      type: "assistant",
      id: "reply",
      content: [{ type: "text", text: JSON.stringify(decision("allow")) }],
      tokens,
    },
  ];
  const attempt = new ReviewAttempt("generation_fixture", 5000);
  try {
    return await run.backend.review(envelope, attempt, run.client, undefined, {
      config: config({
        model: "fixture/reviewer",
        variant: "max",
        outputFormat: "text",
      }),
    });
  } finally {
    attempt.close("finished");
  }
}

test.each(["json_schema", "text"] as const)(
  "a message without counts after the decision changes nothing (%s)",
  async (outputFormat) => {
    const run = decisionRun(outputFormat, "allow", failTokens, {
      extra: [{ type: "assistant", id: "after", content: [] }],
    });
    const result = await run.review();
    expectQuestion(result);
  },
);

test("the last of several answers gives the token count", async () => {
  const run = v2ReviewFixture({ outputFormat: "text" });
  let sent = 0;
  run.stubs["session.prompt"] = async (input: StubInput): Promise<unknown> => {
    sent = await contextStep(run, `${input.sessionID}`);
    return { id: "inbox_review" };
  };
  run.stubs["session.context"] = async (): Promise<unknown> => [
    { type: "user", id: "inbox_review", text: "evidence" },
    {
      type: "assistant",
      id: "earlier",
      content: [{ type: "text", text: " " }],
      tokens: failTokens(sent),
    },
    {
      type: "assistant",
      id: "last",
      content: [{ type: "text", text: JSON.stringify(decision("allow")) }],
      tokens: { input: 0 },
    },
  ];
  const result = await run.review();
  expect(result.kind).toBe("allow");
});

test("after a rejected call the deciding step's own length and counts are used", async () => {
  const run = v2ReviewFixture();
  let first = 0;
  let second = 0;
  run.stubs["session.prompt"] = async (input: StubInput): Promise<unknown> => {
    const sessionID = `${input.sessionID}`;
    first = await contextStep(run, sessionID);
    await expect(
      run.host.tool.execute({ outcome: "allow" }, { sessionID }),
    ).rejects.toThrow("Invalid review decision");
    second = await contextStep(run, sessionID);
    await run.host.tool.execute(decision("allow"), { sessionID });
    return { id: "inbox_review" };
  };
  run.stubs["session.context"] = async (): Promise<unknown> => {
    const deciding = Math.ceil(first / 6);
    return [
      { type: "user", id: "inbox_review", text: "evidence" },
      {
        type: "assistant",
        id: "rejected",
        content: [
          {
            type: "tool",
            id: "call_error",
            name: TOOL,
            state: { status: "error" },
          },
        ],
        tokens: { input: second },
      },
      {
        type: "assistant",
        id: "reply",
        content: [completed()],
        tokens: { input: deciding },
      },
    ];
  };
  const result = await run.review();
  expect(first / Math.ceil(first / 6)).toBeLessThanOrEqual(6);
  expect(second / Math.ceil(first / 6)).toBeGreaterThan(6);
  expectQuestion(result);
  expect(promptCount(run)).toBe(1);
});

const JEV = "opencode/jev-1.13-free";
const LUNA = "openai/gpt-6-luna";
const REASONING = {
  model: LUNA,
  variant: "high",
  outputFormat: "json_schema",
  timeoutMs: 5_000,
} as const;

function catalog(model: string, packageName?: string): unknown {
  const slash = model.indexOf("/");
  return {
    data: [
      {
        providerID: model.slice(0, slash),
        id: model.slice(slash + 1),
        capabilities: { tools: true },
        variants: [{ id: "max" }],
        ...(packageName === undefined ? {} : { package: packageName }),
      },
    ],
  };
}

function trackList(
  run: V2ReviewFixture,
  answer: (call: number, input: unknown) => unknown,
): () => number {
  let calls = 0;
  run.stubs["model.list"] = async (input: StubInput): Promise<unknown> => {
    calls += 1;
    return answer(calls, input);
  };
  return () => calls;
}

function trackProvider(
  run: V2ReviewFixture,
  answer: (call: number, providerID: string) => unknown,
): () => number {
  let calls = 0;
  Object.assign(run.client, {
    provider: {
      get: async (input: { providerID?: string }): Promise<unknown> => {
        calls += 1;
        return answer(calls, `${input.providerID ?? ""}`);
      },
    },
  });
  return () => calls;
}

function addTokens(run: V2ReviewFixture, tokens: unknown): void {
  const original = run.stubs["session.context"];
  if (original === undefined)
    throw new Error("fixture has no session.context stub");
  run.stubs["session.context"] = async (
    input: StubInput,
    options?: { signal?: AbortSignal },
  ): Promise<unknown> => {
    const result = await original(input, options);
    if (!Array.isArray(result)) return result;
    return result.map((message: unknown) =>
      typeof message === "object" &&
      message !== null &&
      (message as { type?: unknown }).type === "assistant"
        ? { ...(message as Record<string, unknown>), tokens }
        : message,
    );
  };
}

function withPackages(
  harness: V2Harness,
  packages: Record<string, string>,
): void {
  harness.list = (): unknown => ({
    data: (catalogModels(harness.specs) as Array<Record<string, unknown>>).map(
      (model) => {
        const key = `${model.providerID}/${model.id}`;
        const packageName = packages[key];
        return packageName === undefined
          ? model
          : { ...model, package: packageName };
      },
    ),
  });
}

function allowFailRun(
  overrides: Partial<ReviewerConfig> = {},
): V2ReviewFixture {
  return decisionRun("json_schema", "allow", failTokens, { overrides });
}

function forbidLookup(run: V2ReviewFixture): {
  lists: () => number;
  providers: () => number;
} {
  const lists = trackList(run, (call) => {
    if (call > 1) throw new Error("package lookup made");
    return catalog("fixture/reviewer");
  });
  const providers = trackProvider(run, () => {
    throw new Error("package lookup made");
  });
  return { lists, providers };
}

test("an approval that passes the ratio makes no lookup", async () => {
  const run = decisionRun("json_schema", "allow", () => ({ input: 100_000 }));
  const { lists, providers } = forbidLookup(run);
  expect((await run.review()).kind).toBe("allow");
  expect(lists()).toBe(1);
  expect(providers()).toBe(0);
});

test("a too-small count with cached tokens reported asks without a lookup", async () => {
  const run = decisionRun("json_schema", "allow", () => ({
    input: 1,
    cache: { read: 1, write: 1 },
  }));
  const { lists, providers } = forbidLookup(run);
  const result = await run.review();
  expectQuestion(result);
  expect(promptCount(run)).toBe(1);
  expect(lists()).toBe(1);
  expect(providers()).toBe(0);
});

test("an Anthropic package allows a too-small count without cached tokens", async () => {
  const run = allowFailRun();
  const directories: string[] = [];
  const lists = trackList(run, (_call, input) => {
    directories.push(
      (input as { location: { directory: string } }).location.directory,
    );
    return catalog("fixture/reviewer", "@opencode/ai/providers/anthropic");
  });
  const providers = trackProvider(run, () => {
    throw new Error("provider should not be asked");
  });
  expect((await run.review()).kind).toBe("allow");
  expect(promptCount(run)).toBe(1);
  expect(lists()).toBe(2);
  expect(providers()).toBe(0);
  const created = run.calls.find(([name]) => name === "session.create")?.[1] as
    | { location: { directory: string } }
    | undefined;
  if (created === undefined) throw new Error("no session created");
  expect(directories).toEqual([
    created.location.directory,
    created.location.directory,
  ]);
  expect(directories).not.toContain("/workspace/operational");
});

test("a package reported only by the provider allows a too-small count", async () => {
  const run = allowFailRun();
  const lists = trackList(run, () => catalog("fixture/reviewer"));
  const providers = trackProvider(run, () => ({
    location: { directory: "/workspace/operational" },
    data: { package: "@opencode/ai/providers/anthropic" },
  }));
  expect((await run.review()).kind).toBe("allow");
  expect(lists()).toBe(2);
  expect(providers()).toBe(1);
});

test("an OpenAI-compatible package with a Claude model name asks", async () => {
  const model = "fixture/claude-sonnet";
  const run = allowFailRun({ model });
  trackList(run, () =>
    catalog(model, "@opencode/ai/providers/openai-compatible"),
  );
  const result = await run.review();
  expectQuestion(result);
  expect(promptCount(run)).toBe(1);
});

test("an unknown package asks", async () => {
  const run = allowFailRun();
  trackList(run, () =>
    catalog("fixture/reviewer", "@opencode/ai/providers/unknown"),
  );
  const result = await run.review();
  expectQuestion(result);
});

test("a model missing from the package lookup asks", async () => {
  for (const list of [{ data: [] }, {}]) {
    const run = allowFailRun();
    const lists = trackList(run, (call) =>
      call === 1 ? catalog("fixture/reviewer") : list,
    );
    const result = await run.review();
    expectQuestion(result);
    expect(lists()).toBe(2);
  }
});

test("modelFacts keeps a model list without data unknown", async () => {
  const run = v2ReviewFixture();
  run.stubs["model.list"] = async (): Promise<unknown> => ({});
  const attempt = new ReviewAttempt("generation_fixture", 5000);
  try {
    expect(await run.modelFacts(attempt)).toBeUndefined();
  } finally {
    attempt.close("finished");
  }
});

test("preflight names a model list without usable data", async () => {
  const run = v2ReviewFixture();
  run.stubs["model.list"] = async (): Promise<unknown> => ({});
  const result = await run.review();
  expect(result).toMatchObject({
    kind: "escalate",
    reason:
      "reviewer session call failed (Error): OpenCode returned no usable model list",
  });
  expect(run.calls.some(([name]) => name === "session.create")).toBe(false);
});

test("a package lookup that throws asks", async () => {
  const run = allowFailRun();
  const lists = trackList(run, (call) => {
    if (call === 1) return catalog("fixture/reviewer");
    throw new Error("catalog failed");
  });
  const result = await run.review();
  expectQuestion(result);
  expect(lists()).toBe(2);
});

test("a package lookup that returns nothing asks", async () => {
  const run = allowFailRun();
  trackList(run, () => catalog("fixture/reviewer"));
  trackProvider(run, () => ({
    location: { directory: "/workspace/operational" },
    data: {},
  }));
  const result = await run.review();
  expectQuestion(result);
});

test("a package lookup that hangs asks within a small budget", async () => {
  const run = allowFailRun();
  trackList(run, (call) =>
    call === 1 ? catalog("fixture/reviewer") : new Promise<never>(() => {}),
  );
  let now = 0;
  const attempt = new ReviewAttempt("generation_fixture", 60_000, () => now);
  now = 58_000;
  try {
    const result = await run.review(attempt);
    expectQuestion(result);
    expect(promptCount(run)).toBe(1);
  } finally {
    attempt.close("finished");
  }
});

test("an Anthropic package allows and the audit has the warning", async () => {
  const harness = v2Harness();
  withPackages(harness, { [A]: "@opencode/ai/providers/anthropic" });
  addTokens(harness.run, { input: 1 });
  const result = await harness.start();
  expect(result.kind).toBe("allow");
  expect(harness.audits[0]?.warnings).toContain(NOT_COMPARED_WARNING);
  expect(harness.prompts[0]?.text ?? "").not.toContain(NOT_COMPARED_WARNING);
});

test("the package looked up is the session's model after a switch", async () => {
  const harness = v2Harness({ sessions: { ses_main: { model: A } } });
  withPackages(harness, {
    [A]: "@opencode/ai/providers/openai-compatible",
    [B]: "@opencode/ai/providers/anthropic",
  });
  addTokens(harness.run, { input: 1 });
  const first = await harness.start();
  expectQuestion(first);
  harness.sessions.ses_main = { model: B };
  const second = await harness.start();
  expect(second.kind).toBe("allow");
  expect(harness.audits[1]?.warnings).toContain(NOT_COMPARED_WARNING);
});

test("the package looked up after a hand-over is the escalation reviewer's", async () => {
  const saved = process.env.OPENCODE_API_KEY;
  delete process.env.OPENCODE_API_KEY;
  const settings = config({
    model: JEV,
    variant: MODEL_DEFAULT_VARIANT,
    timeoutMs: 5_000,
    escalationReviewer: REASONING,
  });
  const backend = createV2ReviewerBackend(
    {} as Context,
    settings,
    scratchBase(),
  );
  try {
    const harness = v2Harness({
      config: { model: JEV, timeoutMs: 5_000, escalationReviewer: REASONING },
      specs: [
        { model: JEV, tools: true, variants: ["high", "max"] },
        { model: LUNA, tools: true, variants: ["high"] },
      ],
      backend,
    });
    withPackages(harness, {
      [JEV]: "@opencode/ai/providers/openai-compatible",
      [LUNA]: "@opencode/ai/providers/anthropic",
    });
    addTokens(harness.run, { input: 1 });
    const result = await harness.start({ budgetMs: 30_000 });
    expect(result.kind).toBe("allow");
    expect(harness.audits[0]?.warnings).toContain(NOT_COMPARED_WARNING);
  } finally {
    await backend.dispose();
    if (saved === undefined) delete process.env.OPENCODE_API_KEY;
    else process.env.OPENCODE_API_KEY = saved;
  }
});

test("the escalation reviewer with variant default creates a session without a variant", async () => {
  const saved = process.env.OPENCODE_API_KEY;
  delete process.env.OPENCODE_API_KEY;
  const escalation = {
    model: LUNA,
    variant: MODEL_DEFAULT_VARIANT,
    outputFormat: "json_schema" as const,
    timeoutMs: 5_000,
  };
  const settings = config({
    model: JEV,
    variant: MODEL_DEFAULT_VARIANT,
    timeoutMs: 5_000,
    escalationReviewer: escalation,
  });
  const backend = createV2ReviewerBackend(
    {} as Context,
    settings,
    scratchBase(),
  );
  try {
    const harness = v2Harness({
      config: { model: JEV, timeoutMs: 5_000, escalationReviewer: escalation },
      specs: [
        { model: JEV, tools: true, variants: ["high", "max"] },
        { model: LUNA, tools: true, variants: ["default", "high"] },
      ],
      backend,
    });
    withPackages(harness, {
      [JEV]: "@opencode/ai/providers/openai-compatible",
      [LUNA]: "@opencode/ai/providers/anthropic",
    });
    addTokens(harness.run, { input: 1 });
    const result = await harness.start({ budgetMs: 30_000 });
    expect(result.kind).toBe("allow");
    const created = harness.created.find(
      (entry) =>
        (entry.model as { providerID?: string; id?: string } | undefined)
          ?.id === "gpt-6-luna",
    );
    expect(created?.model).toBeDefined();
    expect(created?.model).not.toHaveProperty("variant");
  } finally {
    await backend.dispose();
    if (saved === undefined) delete process.env.OPENCODE_API_KEY;
    else process.env.OPENCODE_API_KEY = saved;
  }
});

test("a deny makes no lookup", async () => {
  const run = decisionRun("json_schema", "deny", failTokens);
  const { lists, providers } = forbidLookup(run);
  expect((await run.review()).kind).toBe("deny");
  expect(lists()).toBe(1);
  expect(providers()).toBe(0);
});

test("a full prompt with a padded 40-row table is approved and a third of its tokens is a question", async () => {
  const table = paddedTable(40);
  const command = `cat <<'EOF' > notes.md\n${table}\nEOF`;
  const envelope: ReviewEnvelope = {
    request: request({
      permission: "bash",
      patterns: [command],
      metadata: { command },
    }),
    directory: "/workspace/operational",
    worktree: "/workspace/operational",
    transcript: "Run printf safe",
    intentHistory: "Run printf safe",
    enrichment: "",
    sshAudit: [],
  };
  const full = v2ReviewFixture({ outputFormat: "text" });
  expect(
    (
      await reviewWithEnvelope(full, envelope, {
        input: PADDED_TABLE_40_TOKENS,
      })
    ).kind,
  ).toBe("allow");
  const cut = v2ReviewFixture({ outputFormat: "text" });
  expectQuestion(
    await reviewWithEnvelope(cut, envelope, {
      input: Math.ceil(PADDED_TABLE_40_TOKENS / 3),
    }),
  );
});

test("a saved default with session sends no variant once the model is fixed", async () => {
  const saved = resolveConfig({ model: SESSION_MODEL });
  expect(saved.variant).toBe(MODEL_DEFAULT_VARIANT);
  const run = decisionRun("text", "allow", () => ({ input: 100_000 }), {
    overrides: {
      model: "fixture/reviewer",
      variant: saved.variant,
    },
  });
  run.stubs["model.list"] = async (): Promise<unknown> => ({
    data: [
      {
        providerID: "fixture",
        id: "reviewer",
        capabilities: { tools: true },
        variants: [{ id: "default" }, { id: "max" }],
      },
    ],
  });
  expect((await run.review()).kind).toBe("allow");
  const created = run.calls.find(([name]) => name === "session.create")?.[1] as
    | { model: Record<string, unknown> }
    | undefined;
  if (created === undefined) throw new Error("no session created");
  expect(created.model).not.toHaveProperty("variant");
});
