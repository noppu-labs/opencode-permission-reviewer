import { afterEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeCapabilities } from "../src/adapters/opencode/capability-detection.ts";
import type {
  ClientResponse,
  RuntimeContext,
} from "../src/adapters/opencode/types.ts";
import { V1ReviewerBackend } from "../src/adapters/opencode/v1/reviewer-backend.ts";
import { TEXT_MODE_RETRY_NOTE } from "../src/adapters/opencode/v1/v1-review-prompt.ts";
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
import { config, decision, MockClient, request, runtime } from "./helpers.ts";
import type { ModelSpec } from "./runtime/runtime-session-model-fixture.ts";
import {
  expectQuestion,
  failTokens,
  type Outcome,
  type OutputFormat,
  PADDED_TABLE_40_TOKENS,
  paddedTable,
  wholePromptCases,
} from "./whole-prompt-cases.ts";

const bases: string[] = [];
afterEach(async () => {
  await Promise.all(
    bases.splice(0).map((base) => rm(base, { recursive: true, force: true })),
  );
});

interface PromptBody {
  system: string;
  parts: Array<{ type: string; text: string }>;
}

function bodyOf(options: unknown): PromptBody {
  return (options as { body: PromptBody }).body;
}

function countedBody(options: unknown): number {
  const body = bodyOf(options);
  return (
    countChars(body.system) +
    body.parts.reduce((sum, part) => sum + countChars(part.text), 0)
  );
}

interface Harness {
  client: MockClient;
  backend: V1ReviewerBackend;
  review: (
    given?: ReviewAttempt,
  ) => Promise<Awaited<ReturnType<V1ReviewerBackend["review"]>>>;
}

function harness(
  overrides: Partial<ReviewerConfig> = {},
  envelopeOverrides: Partial<ReviewEnvelope> = {},
): Harness {
  const base = mkdtempSync(join(tmpdir(), "reviewer-v1-whole-prompt-"));
  bases.push(base);
  const client = new MockClient();
  client.session.abort = async (): Promise<ClientResponse<unknown>> => ({
    data: true,
  });
  client.session.delete = async (): Promise<ClientResponse<unknown>> => ({
    data: true,
  });
  client.tool.ids = async (): Promise<ClientResponse<string[]>> => ({
    data: ["bash", "StructuredOutput", "read"],
  });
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
    () => {},
  );
  const review = async (
    given?: ReviewAttempt,
  ): ReturnType<Harness["review"]> => {
    const envelope: ReviewEnvelope = {
      request: request(),
      directory: "/workspace/operational",
      worktree: "/workspace/operational",
      transcript: "Run printf safe",
      intentHistory: "Run printf safe",
      enrichment: "",
      sshAudit: [],
      ...envelopeOverrides,
    };
    const attempt = given ?? new ReviewAttempt("generation_fixture", 5000);
    try {
      return await backend.review(envelope, attempt);
    } finally {
      if (given === undefined) attempt.close("cancelled");
    }
  };
  return { client, backend, review };
}

function replyResponse(
  outputFormat: OutputFormat,
  outcome: Outcome,
  tokens: unknown,
): ClientResponse<Record<string, unknown>> {
  const info: Record<string, unknown> = { tokens };
  if (outputFormat === "json_schema") info.structured = decision(outcome);
  return {
    data: {
      info,
      parts:
        outputFormat === "text"
          ? [{ type: "text", text: JSON.stringify(decision(outcome)) }]
          : [],
    },
  };
}

function decisionRun(
  outputFormat: OutputFormat,
  outcome: Outcome,
  tokensFor: (sent: number) => unknown,
  overrides: Partial<ReviewerConfig> = {},
): Harness {
  const run = harness({ outputFormat, ...overrides });
  run.client.promptImpl = async (
    options: unknown,
  ): Promise<ClientResponse<Record<string, unknown>>> =>
    replyResponse(outputFormat, outcome, tokensFor(countedBody(options)));
  return run;
}

const promptCount = (run: Harness): number => run.client.prompts.length;

wholePromptCases((outputFormat, outcome, tokensFor, overrides = {}) => {
  const run = decisionRun(outputFormat, outcome, tokensFor, overrides);
  return { review: () => run.review(), promptCount: () => promptCount(run) };
});

test("the second text try measures the prompt and the retry note", async () => {
  const run = harness({ outputFormat: "text" });
  let base = 0;
  let attempts = 0;
  run.client.promptImpl = async (
    options: unknown,
  ): Promise<ClientResponse<Record<string, unknown>>> => {
    attempts += 1;
    if (attempts === 1) {
      base = countedBody(options);
      return {
        data: {
          info: {},
          parts: [{ type: "text", text: "not a decision" }],
        },
      };
    }
    expect(bodyOf(options).parts.at(-1)?.text).toBe(TEXT_MODE_RETRY_NOTE);
    const sent = countedBody(options);
    expect(sent).toBe(base + countChars(TEXT_MODE_RETRY_NOTE));
    const tokens = Math.ceil(base / 6);
    expect(base / tokens).toBeLessThanOrEqual(6);
    expect(sent / tokens).toBeGreaterThan(6);
    return replyResponse("text", "allow", { input: tokens });
  };
  const result = await run.review();
  expect(promptCount(run)).toBe(2);
  expectQuestion(result);
});

const JEV = "opencode/jev-1.13-free";
const LUNA = "openai/gpt-6-luna";

interface ProviderModelSpec extends Pick<ModelSpec, "model" | "context"> {
  npm?: string;
}

function providersPayload(specs: readonly ProviderModelSpec[]): unknown {
  const providers = new Map<string, Record<string, unknown>>();
  for (const spec of specs) {
    const slash = spec.model.indexOf("/");
    const provider = spec.model.slice(0, slash);
    const id = spec.model.slice(slash + 1);
    const models = providers.get(provider) ?? {};
    models[id] = {
      ...(spec.npm === undefined ? {} : { api: { npm: spec.npm } }),
      ...(spec.context === undefined
        ? {}
        : { limit: { context: spec.context } }),
    };
    providers.set(provider, models);
  }
  return {
    providers: [...providers].map(([id, models]) => ({ id, models })),
  };
}

function installProviders(
  client: MockClient,
  answer: (
    call: number,
  ) => Promise<ClientResponse<unknown>> | ClientResponse<unknown>,
): { calls: () => number; directories: string[] } {
  let calls = 0;
  const directories: string[] = [];
  Object.assign(client, {
    config: {
      providers: async (options: unknown): Promise<ClientResponse<unknown>> => {
        calls += 1;
        directories.push(
          (options as { query: { directory: string } }).query.directory,
        );
        return answer(calls);
      },
    },
  });
  return { calls: () => calls, directories };
}

function installModels(
  client: MockClient,
  specs: readonly ProviderModelSpec[],
): { calls: () => number; directories: string[] } {
  return installProviders(client, () => ({ data: providersPayload(specs) }));
}

function runtimeHarness(
  client: MockClient,
  overrides: Partial<ReviewerConfig>,
): ReturnType<typeof runtime> {
  const base = mkdtempSync(join(tmpdir(), "reviewer-v1-whole-prompt-"));
  bases.push(base);
  return runtime(client, overrides, undefined, {
    reviewerDirectoryBase: base,
  });
}

function allowJson(
  tokens: unknown,
): () => Promise<ClientResponse<Record<string, unknown>>> {
  return async () => replyResponse("json_schema", "allow", tokens);
}

function promptText(options: unknown): string {
  const body = bodyOf(options);
  return body.system + body.parts.reduce((sum, part) => sum + part.text, "");
}

const ANTHROPIC = [
  { model: "fixture/reviewer", npm: "@ai-sdk/anthropic" },
] as const;

test("an approval that passes the ratio makes no lookup", async () => {
  const run = decisionRun("json_schema", "allow", () => ({
    input: 100_000,
  }));
  const providers = installModels(run.client, ANTHROPIC);
  expect((await run.review()).kind).toBe("allow");
  expect(providers.calls()).toBe(0);
});

test("a too-small count with cached tokens reported asks without a lookup", async () => {
  const run = decisionRun("json_schema", "allow", () => ({
    input: 1,
    cache: { read: 1, write: 1 },
  }));
  const providers = installModels(run.client, ANTHROPIC);
  const result = await run.review();
  expectQuestion(result);
  expect(promptCount(run)).toBe(1);
  expect(providers.calls()).toBe(0);
});

test("an Anthropic package allows a too-small count without cached tokens", async () => {
  const run = decisionRun("json_schema", "allow", failTokens);
  const providers = installModels(run.client, ANTHROPIC);
  expect((await run.review()).kind).toBe("allow");
  expect(promptCount(run)).toBe(1);
  expect(providers.calls()).toBe(1);
  const created = run.client.creates[0] as {
    query: { directory: string };
  };
  expect(providers.directories).toEqual([created.query.directory]);
  expect(providers.directories).not.toContain("/workspace/operational");
});

test("an OpenAI-compatible package with a Claude model name asks", async () => {
  const model = "fixture/claude-sonnet";
  const run = decisionRun("json_schema", "allow", failTokens, { model });
  const providers = installModels(run.client, [
    { model, npm: "@ai-sdk/openai-compatible" },
  ]);
  const result = await run.review();
  expectQuestion(result);
  expect(promptCount(run)).toBe(1);
  expect(providers.calls()).toBe(1);
});

test("an unknown package asks", async () => {
  const run = decisionRun("json_schema", "allow", failTokens);
  installModels(run.client, [
    { model: "fixture/reviewer", npm: "some-unknown-provider" },
  ]);
  const result = await run.review();
  expectQuestion(result);
});

test("a model missing from the provider lookup asks", async () => {
  for (const data of [providersPayload([]), {}]) {
    const run = decisionRun("json_schema", "allow", failTokens);
    installProviders(run.client, () => ({ data }));
    const result = await run.review();
    expectQuestion(result);
  }
});

test("modelFacts keeps a provider list without providers unknown", async () => {
  const run = harness();
  installProviders(run.client, () => ({ data: {} }));
  const attempt = new ReviewAttempt("generation_fixture", 5000);
  try {
    expect(
      await run.backend.modelFacts(attempt, "fixture/reviewer"),
    ).toBeUndefined();
  } finally {
    attempt.close("finished");
  }
});

test("a package lookup that throws asks", async () => {
  const run = decisionRun("json_schema", "allow", failTokens);
  installProviders(run.client, async () => {
    throw new Error("providers failed");
  });
  const result = await run.review();
  expectQuestion(result);
});

test("a package lookup that returns nothing asks", async () => {
  const run = decisionRun("json_schema", "allow", failTokens);
  installModels(run.client, [{ model: "fixture/reviewer" }]);
  const result = await run.review();
  expectQuestion(result);
});

test("a package lookup that hangs asks within a small budget", async () => {
  const run = harness({ outputFormat: "json_schema" });
  run.client.promptImpl = allowJson({ input: 1 });
  installProviders(run.client, () => new Promise<never>(() => {}));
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
  const client = new MockClient();
  installModels(client, ANTHROPIC);
  client.promptImpl = allowJson({ input: 1 });
  const harness = runtimeHarness(client, {
    model: "fixture/reviewer",
    variant: "max",
    outputFormat: "json_schema",
  });
  const result = await harness.runtime.process(request());
  expect(result.kind).toBe("allow");
  expect(harness.ctx.auditRecords[0]?.warnings).toContain(NOT_COMPARED_WARNING);
  expect(promptText(client.prompts[0])).not.toContain(NOT_COMPARED_WARNING);
});

test("the package looked up is the session's model after a switch", async () => {
  const client = new MockClient();
  let current = "fixture/model-a";
  client.session.get = async (
    options: unknown,
  ): Promise<ClientResponse<Record<string, unknown>>> => {
    const id = (options as { path: { id: string } }).path.id;
    const slash = current.indexOf("/");
    return {
      data: {
        id,
        model: {
          providerID: current.slice(0, slash),
          id: current.slice(slash + 1),
        },
      },
    };
  };
  installModels(client, [
    { model: "fixture/model-a", npm: "@ai-sdk/openai-compatible" },
    { model: "fixture/model-b", npm: "@ai-sdk/anthropic" },
  ]);
  client.promptImpl = allowJson({ input: 1 });
  const harness = runtimeHarness(client, {
    model: SESSION_MODEL,
    variant: MODEL_DEFAULT_VARIANT,
  });
  const first = await harness.runtime.process(request());
  expectQuestion(first);
  current = "fixture/model-b";
  const second = await harness.runtime.process(request({ id: "per_2" }));
  expect(second.kind).toBe("allow");
  expect(harness.ctx.auditRecords[1]?.warnings).toContain(NOT_COMPARED_WARNING);
});

async function afterHandover(
  variant: string,
): Promise<{ body: PromptBody; warnings: unknown }> {
  const saved = process.env.OPENCODE_API_KEY;
  delete process.env.OPENCODE_API_KEY;
  const client = new MockClient();
  installModels(client, [
    { model: JEV, npm: "@ai-sdk/openai-compatible" },
    { model: LUNA, npm: "@ai-sdk/anthropic" },
  ]);
  client.promptImpl = allowJson({ input: 1 });
  const harness = runtimeHarness(client, {
    model: JEV,
    variant: "max",
    systemOneEscalation: "reasoning-first",
    escalationReviewer: {
      model: LUNA,
      variant,
      outputFormat: "json_schema",
      timeoutMs: 5_000,
    },
  });
  try {
    const result = await harness.runtime.process(request());
    expect(result.kind).toBe("allow");
    return {
      body: bodyOf(client.prompts[0]),
      warnings: harness.ctx.auditRecords[0]?.warnings,
    };
  } finally {
    if (saved === undefined) delete process.env.OPENCODE_API_KEY;
    else process.env.OPENCODE_API_KEY = saved;
  }
}

test("the package looked up after a hand-over is the escalation reviewer's", async () => {
  const { body, warnings } = await afterHandover("high");
  expect(warnings).toContain(NOT_COMPARED_WARNING);
  expect(body).toHaveProperty("variant", "high");
});

test("the escalation reviewer with variant default sends no variant", async () => {
  const { body } = await afterHandover(MODEL_DEFAULT_VARIANT);
  expect(body).not.toHaveProperty("variant");
});

test("a deny makes no lookup", async () => {
  const run = decisionRun("json_schema", "deny", failTokens);
  const providers = installModels(run.client, ANTHROPIC);
  expect((await run.review()).kind).toBe("deny");
  expect(providers.calls()).toBe(0);
});

test("a full prompt with a padded 40-row table is approved and a third of its tokens is a question", async () => {
  const table = paddedTable(40);
  const command = `cat <<'EOF' > notes.md\n${table}\nEOF`;
  const envelope = {
    request: request({
      permission: "bash",
      patterns: [command],
      metadata: { command },
    }),
  };
  const full = harness({ outputFormat: "text" }, envelope);
  full.client.promptImpl = async (): Promise<
    ClientResponse<Record<string, unknown>>
  > => replyResponse("text", "allow", { input: PADDED_TABLE_40_TOKENS });
  expect((await full.review()).kind).toBe("allow");
  const cut = harness({ outputFormat: "text" }, envelope);
  cut.client.promptImpl = async (): Promise<
    ClientResponse<Record<string, unknown>>
  > =>
    replyResponse("text", "allow", {
      input: Math.ceil(PADDED_TABLE_40_TOKENS / 3),
    });
  expectQuestion(await cut.review());
});

test("a saved default with session sends no variant once the model is fixed", async () => {
  const saved = resolveConfig({ model: SESSION_MODEL });
  expect(saved.variant).toBe(MODEL_DEFAULT_VARIANT);
  const run = harness({
    model: "fixture/reviewer",
    variant: saved.variant,
    outputFormat: "text",
  });
  run.client.nextText = JSON.stringify(decision("allow"));
  expect((await run.review()).kind).toBe("allow");
  expect(bodyOf(run.client.prompts[0])).not.toHaveProperty("variant");
});
