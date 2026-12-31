import { afterEach, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClientResponse } from "../../src/adapters/opencode/types.ts";
import {
  MODEL_DEFAULT_VARIANT,
  type ReviewerConfig,
  SESSION_MODEL,
} from "../../src/kernel/reviewer-config.ts";
import { DEFAULT_RISK_POLICY } from "../../src/modules/config/models/config-risk-policy.ts";
import { renderVerifiedSshScriptCommand } from "../../src/modules/evidence/ssh/verified-ssh-command.ts";
import { sessionLookupTimeoutMs } from "../../src/modules/review/services/session-reviewer.ts";
import { ReviewUiState } from "../../src/modules/status/services/ui-state.ts";
import { decision, MockClient, request, runtime } from "../helpers.ts";
import { NO_LOOKUP_CASES } from "../no-lookup-cases.ts";
import { longMessages, manualReply } from "./runtime-fixtures.ts";
import {
  A,
  allowBoth,
  B,
  defaultSpecs,
  installProviders,
  installSessions,
  lastAudit,
  lastStatus,
  promptBody,
  promptModel,
  promptTextOf,
  providerPayload,
  SESSION,
  setup,
  systemTextOf,
} from "./runtime-session-model-fixture.ts";

const NO_MODEL = "opencode/jev-1.13-free";
const UNKNOWN = `This session's model is not known, so nothing reviewed this request. Write a message in your session, or set "model" in ~/.config/opencode/permission-reviewer.jsonc and restart OpenCode.`;
const SHORTENED_REASON =
  "older messages were left out to fit the model's context window";
const V1_ADDED_CHARS = 9_600;
const NEWEST = "NEWEST_MESSAGE";
const SCRIPT_ANALYSIS =
  "Runs a fixed diagnostic command without deleting files or accessing credentials.";

const bases: string[] = [];
afterEach(async () => {
  await Promise.all(
    bases.splice(0).map((base) => rm(base, { recursive: true, force: true })),
  );
});

beforeAll(async () => {
  await mkdir("/tmp/opencode", { recursive: true });
});

function unavailable(model: string): string {
  return `The session's model "${model}" is not available to the reviewer. If only this project sets it up, add it to your global OpenCode config.`;
}

function systemOneByProvider(model: string): string {
  return `The session's model "${model}" counts as a System One model, because systemOneProvider names its provider without modelIDs. Set systemOneProvider.modelIDs to limit it to the decision models and restart OpenCode.`;
}

function systemOneChatModel(model: string): string {
  return `The session's model "${model}" is a System One model, and only a chat model can review when the reviewer follows the session. Switch the session's model or set "model" in ~/.config/opencode/permission-reviewer.jsonc and restart OpenCode.`;
}

function limitFor(tokens: number): number {
  return Math.floor(tokens * 0.75 * 3.2);
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let tries = 0; tries < 2_000; tries += 1) {
    if (condition()) return;
    await Bun.sleep(1);
  }
  throw new Error("condition was not met");
}

test("sessionLookupTimeoutMs is a quarter of the time left, at most 10 s and at least 1", () => {
  const at = (remainingMs: number): { remainingMs(): number } => ({
    remainingMs: (): number => remainingMs,
  });
  expect(sessionLookupTimeoutMs(at(60_000))).toBe(10_000);
  expect(sessionLookupTimeoutMs(at(20_000))).toBe(5_000);
  expect(sessionLookupTimeoutMs(at(3))).toBe(1);
  expect(sessionLookupTimeoutMs(at(0))).toBe(1);
});

test("sessionLookupTimeoutMs gives a whole number", () => {
  expect(sessionLookupTimeoutMs({ remainingMs: () => 1_001 })).toBe(250);
});

test("the session's model reviews and a switch changes the next review", async () => {
  const { client, harness, sessions, providers } = setup();
  const first = await harness.runtime.process(request());
  expect(first.kind).toBe("allow");
  expect(promptModel(client, 0)).toBe(A);
  expect(lastAudit(harness)?.reviewerModel).toBe(A);
  expect(lastStatus(client)).toMatchObject({
    model: A,
    variant: MODEL_DEFAULT_VARIANT,
  });
  sessions.ses_main = { model: B };
  const second = await harness.runtime.process(request({ id: "per_2" }));
  expect(second.kind).toBe("allow");
  expect(promptModel(client, 1)).toBe(B);
  expect(lastAudit(harness)?.reviewerModel).toBe(B);
  expect(lastStatus(client)).toMatchObject({
    model: B,
    variant: MODEL_DEFAULT_VARIANT,
  });
  expect(providers()).toBe(2);
});

test("three waiting requests keep one model each when the session switches", async () => {
  const client = new MockClient();
  const sessions = { ses_main: { model: A } };
  installSessions(client, sessions);
  let factsCalls = 0;
  let ready!: () => void;
  const readyPromise = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const specs = defaultSpecs();
  Object.assign(client, {
    config: {
      providers: async () => {
        factsCalls += 1;
        if (factsCalls === 3) ready();
        await gate;
        return { data: providerPayload(specs) };
      },
    },
  });
  allowBoth(client);
  const harness = runtime(client, SESSION);
  const works = ["per_1", "per_2", "per_3"].map((id) =>
    harness.runtime.process(request({ id })),
  );
  await readyPromise;
  sessions.ses_main = { model: B };
  release();
  const results = await Promise.all(works);
  expect(results.map((result) => result.kind)).toEqual([
    "allow",
    "allow",
    "allow",
  ]);
  expect(client.prompts).toHaveLength(3);
  for (const index of [0, 1, 2]) expect(promptModel(client, index)).toBe(A);
  expect(harness.ctx.auditRecords.every((r) => r.reviewerModel === A)).toBe(
    true,
  );
  const next = await harness.runtime.process(request({ id: "per_4" }));
  expect(next.kind).toBe("allow");
  expect(promptModel(client, 3)).toBe(B);
  expect(lastAudit(harness)?.reviewerModel).toBe(B);
});

test("a subagent on another model is reviewed by the main session's model", async () => {
  const { client, harness } = setup({
    sessions: {
      ses_main: { model: A },
      ses_child: { model: B, parentID: "ses_main" },
    },
  });
  const result = await harness.runtime.process(
    request({ sessionID: "ses_child" }),
  );
  expect(result.kind).toBe("allow");
  expect(promptModel(client)).toBe(A);
  expect(lastAudit(harness)?.reviewerModel).toBe(A);
});

test("no known model asks with the exact text, calls no model, and records none", async () => {
  const { client, harness, providers } = setup({
    sessions: { ses_main: {} },
  });
  const result = await harness.runtime.process(request());
  expect(result).toMatchObject({
    kind: "escalate",
    reason: UNKNOWN,
    decisionSource: "failure-safe",
    escalationDisposition: "manual",
  });
  expect(client.prompts).toHaveLength(0);
  expect(client.creates).toHaveLength(0);
  expect(providers()).toBe(0);
  expect(lastAudit(harness)).not.toHaveProperty("reviewerModel");
  expect(lastStatus(client)).toMatchObject({
    model: SESSION_MODEL,
    variant: MODEL_DEFAULT_VARIANT,
  });
  const denied = setup({
    sessions: { ses_main: {} },
    overrides: {
      riskPolicy: { ...DEFAULT_RISK_POLICY, onReviewerFailure: "deny" },
    },
  });
  const deniedResult = await denied.harness.runtime.process(request());
  expect(deniedResult).toMatchObject({
    kind: "deny",
    reason: UNKNOWN,
    escalationDisposition: "deny",
  });
  expect(lastAudit(denied.harness)).not.toHaveProperty("reviewerModel");
});

test("no model found: the status is session/default throughout and the audit has no reviewerModel", async () => {
  const { client, harness } = setup({ sessions: { ses_main: {} } });
  const result = await harness.runtime.process(request());
  expect(result.kind).toBe("escalate");
  expect(client.uiStatuses.length).toBeGreaterThanOrEqual(2);
  for (const status of client.uiStatuses)
    expect(status).toMatchObject({
      model: SESSION_MODEL,
      variant: MODEL_DEFAULT_VARIANT,
    });
  expect(lastStatus(client)?.phase).toBe("manual");
  expect(lastAudit(harness)).not.toHaveProperty("reviewerModel");
});

test("a hanging lookup with a small budget reads the not known text", async () => {
  const client = new MockClient();
  installSessions(client, { ses_main: { model: A } });
  const providers = installProviders(client, defaultSpecs());
  let attemptSignal: AbortSignal | undefined;
  client.session.get = (options: unknown): Promise<ClientResponse<unknown>> => {
    const signal = (options as { signal?: AbortSignal }).signal;
    if (attemptSignal === undefined) attemptSignal = signal;
    if (signal !== attemptSignal) return new Promise(() => {});
    return Promise.resolve({ data: { id: "ses_main" } });
  };
  allowBoth(client);
  const harness = runtime(client, { ...SESSION, reviewBudgetMs: 1_200 });
  const result = await harness.runtime.process(request());
  expect(result).toMatchObject({
    kind: "escalate",
    reason: UNKNOWN,
    decisionSource: "failure-safe",
  });
  expect(client.prompts).toHaveLength(0);
  expect(providers.calls()).toBe(0);
  expect(lastAudit(harness)).not.toHaveProperty("reviewerModel");
});

test("a model that is not listed asks with its name, calls no model, and the audit names it", async () => {
  const missing = "fixture/missing";
  const { client, harness, providers } = setup({
    sessions: { ses_main: { model: missing } },
  });
  const result = await harness.runtime.process(request());
  expect(result).toMatchObject({
    kind: "escalate",
    reason: unavailable(missing),
    decisionSource: "failure-safe",
  });
  expect(client.prompts).toHaveLength(0);
  expect(client.creates).toHaveLength(0);
  expect(providers()).toBe(1);
  expect(lastAudit(harness)?.reviewerModel).toBe(missing);
  expect(lastStatus(client)).toMatchObject({
    model: missing,
    variant: MODEL_DEFAULT_VARIANT,
  });
});

const SYSTEM_ONE_CASES: ReadonlyArray<{
  name: string;
  model: string;
  overrides: Partial<ReviewerConfig>;
  reason: string;
}> = [
  {
    name: "a fixed table System One model",
    model: NO_MODEL,
    overrides: {},
    reason: systemOneChatModel(NO_MODEL),
  },
  {
    name: "a generic System One provider model listed in modelIDs",
    model: "acme/special",
    overrides: {
      systemOneProvider: { providerID: "acme", modelIDs: ["special"] },
    },
    reason: systemOneChatModel("acme/special"),
  },
  {
    name: "a generic System One provider model without modelIDs",
    model: "acme/other",
    overrides: { systemOneProvider: { providerID: "acme" } },
    reason: systemOneByProvider("acme/other"),
  },
];

test.each(SYSTEM_ONE_CASES)(
  "a session on $name asks with its name and makes no facts lookup",
  async ({ model, overrides, reason }) => {
    const { client, harness, providers } = setup({
      sessions: { ses_main: { model } },
      overrides,
    });
    const result = await harness.runtime.process(request());
    expect(result).toMatchObject({
      kind: "escalate",
      reason,
      decisionSource: "failure-safe",
    });
    expect(client.prompts).toHaveLength(0);
    expect(client.creates).toHaveLength(0);
    expect(providers()).toBe(0);
    expect(lastAudit(harness)?.reviewerModel).toBe(model);
  },
);

test("a model without tools is asked in text format and its answer counts", async () => {
  const { client, harness } = setup({
    specs: [{ model: A, tools: false, variants: ["max"] }],
    overrides: { outputFormat: "json_schema" },
  });
  const result = await harness.runtime.process(request());
  expect(result.kind).toBe("allow");
  const body = promptBody(client);
  expect(body.format).toEqual({ type: "text" });
  expect(body.variant).toBeUndefined();
  expect(
    (body.tools as Record<string, boolean>).StructuredOutput,
  ).toBeUndefined();
  expect(lastAudit(harness)?.reviewerModel).toBe(A);
});

test("with a fixed model a model without tools fails as before", async () => {
  const client = new MockClient();
  installProviders(client, [{ model: A, tools: false, variants: ["max"] }]);
  client.nextStructured = undefined;
  client.nextText = JSON.stringify(decision("allow"));
  const harness = runtime(client, {
    model: A,
    variant: "max",
    outputFormat: "json_schema",
  });
  const result = await harness.runtime.process(request());
  expect(result.kind).toBe("escalate");
  expect(result.reason).toContain("missing or invalid structured output");
  expect(client.prompts).toHaveLength(1);
  const body = promptBody(client);
  expect((body.format as { type: string }).type).toBe("json_schema");
  expect((body.tools as Record<string, boolean>).StructuredOutput).toBe(true);
});

test.each([
  {
    configured: MODEL_DEFAULT_VARIANT,
    offered: ["low", "high"],
    sent: undefined,
    shown: MODEL_DEFAULT_VARIANT,
  },
  {
    configured: "high",
    offered: ["low", "high"],
    sent: "high",
    shown: "high",
  },
  {
    configured: "high",
    offered: ["low"],
    sent: undefined,
    shown: MODEL_DEFAULT_VARIANT,
  },
])(
  "variant $configured with $offered offered sends $sent and shows $shown",
  async ({ configured, offered, sent, shown }) => {
    const { client, harness } = setup({
      specs: [{ model: A, tools: true, variants: offered }],
      overrides: { variant: configured },
    });
    const result = await harness.runtime.process(request());
    expect(result.kind).toBe("allow");
    expect(promptBody(client).variant).toBe(sent);
    expect(lastStatus(client)?.variant).toBe(shown);
  },
);

test("a set variant is kept when the host reports no variants", async () => {
  const { client, harness } = setup({
    specs: [{ model: A, tools: true }],
    overrides: { variant: "high" },
  });
  const result = await harness.runtime.process(request());
  expect(result.kind).toBe("allow");
  expect(promptBody(client).variant).toBe("high");
  expect(lastStatus(client)?.variant).toBe("high");
});

test.each([
  {
    offered: ["low"],
    configured: "high",
    shown: MODEL_DEFAULT_VARIANT,
    chosen: 2,
  },
  {
    offered: ["low", "high"],
    configured: "high",
    shown: "high",
    chosen: 1,
  },
])(
  "the chosen reviewing status names the fitted variant $shown",
  async ({ offered, configured, shown, chosen }) => {
    const { client, harness } = setup({
      specs: [{ model: A, tools: true, variants: offered }],
      overrides: { variant: configured },
    });
    const result = await harness.runtime.process(request());
    expect(result.kind).toBe("allow");
    const reviewing = client.uiStatuses.filter(
      (status) => status.phase === "reviewing",
    );
    expect(reviewing.filter((status) => status.model === A)).toHaveLength(
      chosen,
    );
    expect(reviewing.at(-1)).toMatchObject({ model: A, variant: shown });
    const timeoutMs = reviewing[0]?.timeoutMs ?? 0;
    const state = new ReviewUiState({
      model: SESSION_MODEL,
      variant: MODEL_DEFAULT_VARIANT,
      timeoutMs,
    });
    const asked = state.asked(request(), 1_000);
    for (const status of reviewing) {
      expect(status.timeoutMs).toBe(timeoutMs);
      state.apply(status);
    }
    expect(state.get("per_1")?.emittedAt).toBe(asked.emittedAt);
    expect(state.get("per_1")?.variant).toBe(shown);
  },
);

test("a small window of the session's model shortens the transcript", async () => {
  const { client, harness } = setup({
    specs: [{ model: A, context: 16_000, tools: true, variants: ["max"] }],
    overrides: { maxContextChars: 100_000 },
  });
  client.messageData = longMessages();
  const result = await harness.runtime.process(request());
  expect(result.kind).toBe("allow");
  const prompt = promptTextOf(client);
  expect(prompt).toContain(NEWEST);
  expect(prompt).toContain(SHORTENED_REASON);
  expect(
    systemTextOf(client).length + prompt.length + V1_ADDED_CHARS,
  ).toBeLessThanOrEqual(limitFor(16_000));
  expect(lastAudit(harness)?.warnings).toContain(SHORTENED_REASON);
});

function noLookupKind(name: string): "deny" | "escalate" {
  return name === "a manual route" || name === "an unusable config"
    ? "escalate"
    : "deny";
}

test.each(NO_LOOKUP_CASES)(
  "$name makes no session or model lookup",
  async ({ name, config: overrides, req }) => {
    const { client, harness, providers } = setup({
      overrides,
    });
    const result = await harness.runtime.process(req);
    expect(result.kind).toBe(noLookupKind(name));
    expect(providers()).toBe(0);
    expect(client.prompts).toHaveLength(0);
    expect(client.creates).toHaveLength(0);
  },
);

test("unreadable answer and server error name the model", async () => {
  const unreadable = setup();
  unreadable.client.promptImpl = async (): Promise<
    ClientResponse<Record<string, unknown>>
  > => ({ data: { info: {} } });
  const badge = await unreadable.harness.runtime.process(request());
  expect(badge.kind).toBe("escalate");
  expect(lastAudit(unreadable.harness)?.reviewerModel).toBe(A);
  expect(lastStatus(unreadable.client)?.model).toBe(A);

  const failed = setup();
  failed.client.promptImpl = async (): Promise<
    ClientResponse<Record<string, unknown>>
  > => ({ error: { message: "model unavailable" } });
  const error = await failed.harness.runtime.process(request());
  expect(error.kind).toBe("escalate");
  expect(error.reason).toContain("session.prompt failed");
  expect(lastAudit(failed.harness)?.reviewerModel).toBe(A);
  expect(lastStatus(failed.client)?.model).toBe(A);
});

test("expired, cancelled and hand-answered reviews name the model", async () => {
  const expired = setup({ overrides: { reviewBudgetMs: 1_200 } });
  expired.client.promptImpl = (): Promise<
    ClientResponse<Record<string, unknown>>
  > => new Promise(() => {});
  try {
    await expired.harness.runtime.process(request());
  } catch {
    // An attempt whose deadline passes rejects the process call.
  }
  expect(lastAudit(expired.harness)?.reviewerModel).toBe(A);

  const cancelled = setup();
  cancelled.client.promptImpl = (): Promise<
    ClientResponse<Record<string, unknown>>
  > => new Promise(() => {});
  cancelled.harness.runtime.handle(request());
  await waitFor(() => cancelled.client.prompts.length === 1);
  await cancelled.harness.runtime.dispose();
  expect(lastAudit(cancelled.harness)?.reviewerModel).toBe(A);

  const manual = setup();
  let resolvePrompt!: (value: ClientResponse<Record<string, unknown>>) => void;
  manual.client.promptImpl = (): Promise<
    ClientResponse<Record<string, unknown>>
  > =>
    new Promise((resolve) => {
      resolvePrompt = resolve;
    });
  manual.harness.runtime.handle(request());
  await waitFor(() => manual.client.prompts.length === 1);
  manualReply(manual.harness, "per_1", "once");
  resolvePrompt({ data: { info: { structured: decision("allow") } } });
  await manual.harness.runtime.waitForIdle();
  expect(lastAudit(manual.harness)?.reviewerModel).toBe(A);
});

test("effectiveConfigHash stays the same after a model switch", async () => {
  const { harness, sessions } = setup();
  await harness.runtime.process(request({ id: "per_1" }));
  sessions.ses_main = { model: B };
  await harness.runtime.process(request({ id: "per_2" }));
  const [first, second] = harness.ctx.auditRecords;
  expect(first?.effectiveConfigHash).toBeString();
  expect(second?.effectiveConfigHash).toBe(first?.effectiveConfigHash);
  expect(second?.reviewerModel).toBe(B);
});

test("a script approved once is read in full again after a model switch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runtime-session-script-"));
  bases.push(directory);
  const content = `echo SCRIPT_BODY_${"x".repeat(3_000)}\n`;
  const path = join(directory, "deploy.sh");
  await writeFile(path, content);
  const command = renderVerifiedSshScriptCommand({
    path,
    destination: "host.invalid",
    sha256: createHash("sha256").update(content).digest("hex"),
    shell: "bash",
  });
  const client = new MockClient();
  const sessions = { ses_main: { model: A } };
  installSessions(client, sessions);
  installProviders(client, defaultSpecs());
  allowBoth(client);
  client.nextStructured = decision("allow", {
    script_analysis: SCRIPT_ANALYSIS,
  });
  const harness = runtime(client, SESSION, undefined, {
    directory,
    worktree: directory,
  });
  const req = request({
    id: "per_script",
    metadata: { command },
    patterns: [command],
  });
  const first = await harness.runtime.process(req);
  expect(first.kind).toBe("allow");
  sessions.ses_main = { model: B };
  const second = await harness.runtime.process(req);
  expect(second.kind).toBe("allow");
  expect(promptModel(client, 1)).toBe(B);
  expect(promptTextOf(client, 0)).toContain("SCRIPT_BODY_");
  expect(promptTextOf(client, 1)).toContain("SCRIPT_BODY_");
  expect(promptTextOf(client, 1)).not.toContain("previously inspected");
  expect(harness.ctx.auditRecords[0]?.verifiedScript?.status).toBe("full");
  expect(harness.ctx.auditRecords[1]?.verifiedScript?.status).toBe("full");
  expect(harness.ctx.auditRecords[1]?.reviewerModel).toBe(B);
});

function recordSessionSignals(
  client: MockClient,
): Set<AbortSignal | undefined> {
  const signals = new Set<AbortSignal | undefined>();
  const installed = client.session.get;
  if (installed === undefined) throw new Error("missing session.get");
  client.session.get = async (
    options: unknown,
  ): Promise<ClientResponse<unknown>> => {
    signals.add((options as { signal?: AbortSignal }).signal);
    return installed(options);
  };
  return signals;
}

test("a fixed chat model reviews, and its status and audit name it", async () => {
  const client = new MockClient();
  installSessions(client, { ses_main: { model: B } });
  const providers = installProviders(client, defaultSpecs());
  allowBoth(client);
  const signals = recordSessionSignals(client);
  const harness = runtime(client, {
    model: A,
    variant: "max",
    outputFormat: "json_schema",
  });
  const result = await harness.runtime.process(request());
  expect(result.kind).toBe("allow");
  expect(promptModel(client)).toBe(A);
  expect(lastStatus(client)).toMatchObject({ model: A, variant: "max" });
  expect(lastAudit(harness)?.reviewerModel).toBe(A);
  expect(signals.size).toBe(1);
  expect(providers.calls()).toBe(1);
});

test("a fixed System One model makes no session or model lookup", async () => {
  const client = new MockClient();
  installSessions(client, { ses_main: { model: A } });
  const providers = installProviders(client, defaultSpecs());
  allowBoth(client);
  const signals = recordSessionSignals(client);
  const harness = runtime(client, {
    model: "acme/one",
    systemOneProvider: {
      providerID: "acme",
      modelIDs: ["one"],
      baseURL: "https://acme.invalid/v1",
      apiKeyEnv: "__T7B_MISSING__",
    },
  });
  const result = await harness.runtime.process(request());
  expect(result.kind).toBe("escalate");
  expect(providers.calls()).toBe(0);
  expect(signals.size).toBe(1);
  expect(client.prompts).toHaveLength(0);
  expect(client.creates).toHaveLength(0);
});
