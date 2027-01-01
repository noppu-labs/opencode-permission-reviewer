import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createV2ReviewerBackend } from "../src/adapters/opencode/v2/backend-factory.ts";
import type { Context } from "../src/adapters/opencode/v2/server-state.ts";
import {
  MODEL_DEFAULT_VARIANT,
  type ReviewerConfig,
  SESSION_MODEL,
} from "../src/kernel/reviewer-config.ts";
import { DEFAULT_RISK_POLICY } from "../src/modules/config/models/config-risk-policy.ts";
import { renderVerifiedSshScriptCommand } from "../src/modules/evidence/ssh/verified-ssh-command.ts";
import { config } from "./helpers.ts";
import { NO_LOOKUP_CASES } from "./no-lookup-cases.ts";
import {
  cleanUpV2ReviewFixtures,
  type StubInput,
  TOOL,
} from "./v2-review-fixture.ts";
import {
  A,
  B,
  catalogModels,
  createdModel,
  defaultSpecs,
  limitFor,
  longContext,
  NEWEST,
  NO_MODEL,
  SCRIPT_ANALYSIS,
  SHORTENED_REASON,
  systemOneByProvider,
  systemOneChatModel,
  UNKNOWN,
  unavailable,
  V2_ADDED_CHARS,
  V2_TOOL_SUFFIX,
  type V2Harness,
  v2Harness,
} from "./v2-session-model-fixture.ts";
import { compactedAt } from "./v2-user-message-log-fixture.ts";

cleanUpV2ReviewFixtures();

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

test("the session's model reviews and a switch changes the next review", async () => {
  const harness = v2Harness();
  const first = await harness.start();
  expect(first.kind).toBe("allow");
  expect(createdModel(harness.created[0] ?? {})).toBe(A);
  expect(harness.audits[0]?.reviewerModel).toBe(A);
  expect(harness.statuses.at(-1)).toMatchObject({
    model: A,
    variant: MODEL_DEFAULT_VARIANT,
  });
  const initial = harness.statuses[0];
  const chosen = harness.statuses[1];
  expect(initial).toMatchObject({
    model: SESSION_MODEL,
    variant: MODEL_DEFAULT_VARIANT,
  });
  expect(chosen).toMatchObject({
    model: A,
    variant: MODEL_DEFAULT_VARIANT,
    emittedAt: initial?.emittedAt,
  });
  harness.sessions.ses_main = { model: B };
  const second = await harness.start();
  expect(second.kind).toBe("allow");
  expect(createdModel(harness.created[1] ?? {})).toBe(B);
  expect(harness.audits[1]?.reviewerModel).toBe(B);
  expect(harness.statuses.at(-1)).toMatchObject({ model: B });
});

test("three waiting requests keep one model each when the session switches", async () => {
  const harness = v2Harness();
  const specs = defaultSpecs();
  let calls = 0;
  let ready!: () => void;
  const readyPromise = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  harness.list = async (): Promise<unknown> => {
    calls += 1;
    if (calls === 3) ready();
    await gate;
    return { data: catalogModels(specs) };
  };
  const works = [harness.start(), harness.start(), harness.start()];
  await readyPromise;
  harness.sessions.ses_main = { model: B };
  release();
  const results = await Promise.all(works);
  expect(results.map((result) => result.kind)).toEqual([
    "allow",
    "allow",
    "allow",
  ]);
  expect(harness.created).toHaveLength(3);
  for (const created of harness.created) expect(createdModel(created)).toBe(A);
  expect(harness.audits.every((record) => record.reviewerModel === A)).toBe(
    true,
  );
  const next = await harness.start();
  expect(next.kind).toBe("allow");
  expect(createdModel(harness.created[3] ?? {})).toBe(B);
  expect(harness.audits.at(-1)?.reviewerModel).toBe(B);
});

test("a subagent on another model is reviewed by the main session's model", async () => {
  const harness = v2Harness({
    sessions: {
      ses_main: { model: A },
      ses_child: { model: B, parentID: "ses_main" },
    },
  });
  const result = await harness.start({
    request: { sessionID: "ses_child" },
  });
  expect(result.kind).toBe("allow");
  expect(createdModel(harness.created[0] ?? {})).toBe(A);
  expect(harness.audits[0]?.reviewerModel).toBe(A);
});

test("no known model asks with the exact text, calls no model, and records none", async () => {
  const harness = v2Harness({ sessions: { ses_main: {} } });
  const result = await harness.start();
  expect(result).toMatchObject({
    kind: "escalate",
    reason: UNKNOWN,
    decisionSource: "failure-safe",
    escalationDisposition: "manual",
  });
  expect(harness.created).toHaveLength(0);
  expect(harness.prompts).toHaveLength(0);
  expect(harness.audits[0]).not.toHaveProperty("reviewerModel");
  expect(harness.statuses.at(-1)).toMatchObject({
    model: SESSION_MODEL,
    variant: MODEL_DEFAULT_VARIANT,
  });
  const denied = v2Harness({
    sessions: { ses_main: {} },
    config: {
      riskPolicy: { ...DEFAULT_RISK_POLICY, onReviewerFailure: "deny" },
    },
  });
  const deniedResult = await denied.start();
  expect(deniedResult).toMatchObject({
    kind: "deny",
    reason: UNKNOWN,
    escalationDisposition: "deny",
  });
  expect(denied.audits[0]).not.toHaveProperty("reviewerModel");
});

test("no model found: the status is session/default throughout and the audit has no reviewerModel", async () => {
  const harness = v2Harness({ sessions: { ses_main: {} } });
  const result = await harness.start();
  expect(result.kind).toBe("escalate");
  expect(harness.statuses.length).toBeGreaterThanOrEqual(2);
  for (const status of harness.statuses)
    expect(status).toMatchObject({
      model: SESSION_MODEL,
      variant: MODEL_DEFAULT_VARIANT,
    });
  expect(harness.statuses.at(-1)?.phase).toBe("manual");
  expect(harness.audits[0]).not.toHaveProperty("reviewerModel");
});

test("a hanging lookup with a small budget reads the not known text", async () => {
  const harness = v2Harness({
    config: { reviewBudgetMs: 1_200, timeoutMs: 5_000 },
  });
  harness.hangModelLookup = true;
  const result = await harness.start({ budgetMs: 1_200 });
  expect(result).toMatchObject({
    kind: "escalate",
    reason: UNKNOWN,
    decisionSource: "failure-safe",
  });
  expect(harness.created).toHaveLength(0);
  expect(harness.prompts).toHaveLength(0);
  expect(harness.modelLists()).toBe(0);
  expect(harness.audits[0]).not.toHaveProperty("reviewerModel");
});

test("a model that is not listed asks with its name, calls no model, and the audit names it", async () => {
  const missing = "fixture/missing";
  const harness = v2Harness({ sessions: { ses_main: { model: missing } } });
  const result = await harness.start();
  expect(result).toMatchObject({
    kind: "escalate",
    reason: unavailable(missing),
    decisionSource: "failure-safe",
  });
  expect(harness.created).toHaveLength(0);
  expect(harness.prompts).toHaveLength(0);
  expect(harness.modelLists()).toBe(1);
  expect(harness.audits[0]?.reviewerModel).toBe(missing);
  expect(harness.statuses.at(-1)).toMatchObject({ model: missing });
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
    const harness = v2Harness({
      sessions: { ses_main: { model } },
      config: overrides,
    });
    const result = await harness.start();
    expect(result).toMatchObject({
      kind: "escalate",
      reason,
      decisionSource: "failure-safe",
    });
    expect(harness.created).toHaveLength(0);
    expect(harness.prompts).toHaveLength(0);
    expect(harness.modelLists()).toBe(0);
    expect(harness.audits[0]?.reviewerModel).toBe(model);
  },
);

test("with a 60-character model every question fits in 300 characters", async () => {
  const id = "m".repeat(52);
  const model = `fixture/${id}`;
  expect(model).toHaveLength(60);
  const cases: ReadonlyArray<{ harness: V2Harness; reason: string }> = [
    { harness: v2Harness({ sessions: { ses_main: {} } }), reason: UNKNOWN },
    {
      harness: v2Harness({ sessions: { ses_main: { model } } }),
      reason: unavailable(model),
    },
    {
      harness: v2Harness({
        sessions: { ses_main: { model } },
        config: { systemOneProvider: { providerID: "fixture" } },
      }),
      reason: systemOneByProvider(model),
    },
    {
      harness: v2Harness({
        sessions: { ses_main: { model } },
        config: {
          systemOneProvider: { providerID: "fixture", modelIDs: [id] },
        },
      }),
      reason: systemOneChatModel(model),
    },
  ];
  for (const { harness, reason } of cases) {
    const result = await harness.start();
    expect(result.reason).toBe(reason);
    expect(reason.length).toBeLessThanOrEqual(300);
  }
});

test("a model without tools is asked in text format and its answer counts", async () => {
  const harness = v2Harness({
    specs: [{ model: A, tools: false, variants: ["max"] }],
    config: { outputFormat: "json_schema" },
  });
  const result = await harness.start();
  expect(result.kind).toBe("allow");
  const created = harness.created[0] ?? {};
  expect(created.permissions).toEqual([
    { action: "*", resource: "*", effect: "deny" },
  ]);
  expect(harness.prompts[0]?.structured).toBe(false);
  expect(harness.prompts[0]?.system).not.toContain(V2_TOOL_SUFFIX);
  expect(harness.audits[0]?.reviewerModel).toBe(A);
});

test("with a fixed model a model without tools fails as before", async () => {
  const harness = v2Harness({
    specs: [{ model: A, tools: false, variants: ["max"] }],
    config: { model: A, variant: "max", outputFormat: "json_schema" },
  });
  const result = await harness.start();
  expect(result.kind).toBe("escalate");
  expect(result.reason).toContain(
    "Reviewer model does not support structured tool output",
  );
  expect(harness.created).toHaveLength(0);
  expect(harness.prompts).toHaveLength(0);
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
    const harness = v2Harness({
      specs: [{ model: A, tools: true, variants: offered }],
      config: { variant: configured },
    });
    const result = await harness.start();
    expect(result.kind).toBe("allow");
    const model = harness.created[0]?.model as Record<string, unknown>;
    expect(model.variant).toBe(sent);
    expect(harness.statuses.at(-1)?.variant).toBe(shown);
  },
);

test("a set variant is kept when the host reports no variants", async () => {
  const harness = v2Harness({
    specs: [{ model: A, tools: true }],
    config: { variant: "high" },
  });
  const result = await harness.start();
  expect(result.kind).toBe("allow");
  const model = harness.created[0]?.model as Record<string, unknown>;
  expect(model.variant).toBe("high");
  expect(harness.statuses.at(-1)?.variant).toBe("high");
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
    const harness = v2Harness({
      specs: [{ model: A, tools: true, variants: offered }],
      config: { variant: configured },
    });
    const result = await harness.start();
    expect(result.kind).toBe("allow");
    const reviewing = harness.statuses.filter(
      (status) => status.phase === "reviewing",
    );
    const initial = reviewing[0];
    if (initial === undefined) throw new Error("no reviewing status");
    expect(reviewing.filter((status) => status.model === A)).toHaveLength(
      chosen,
    );
    expect(reviewing.at(-1)).toMatchObject({ model: A, variant: shown });
    for (const status of reviewing) {
      expect(status.emittedAt).toBe(initial.emittedAt);
      expect(status.timeoutMs).toBe(initial.timeoutMs);
    }
  },
);

test("a followed OpenRouter model is asked with the plugin's label, the main session's own request is not", async () => {
  const model = "openrouter/deepseek/deepseek-v4";
  const harness = v2Harness({
    sessions: { ses_main: { model } },
    specs: [{ model, tools: true }],
  });
  const send = (sessionID: string): string | null => {
    const sent = new Request("https://openrouter.ai/api/v1/chat/completions", {
      headers: { "x-title": "opencode" },
    });
    harness.run.host.httpRequest({
      sessionID,
      model: { providerID: "openrouter", id: "deepseek/deepseek-v4" },
      request: sent,
    });
    return sent.headers.get("x-openrouter-title");
  };
  const titles: Array<string | null> = [];
  const prompt = harness.run.stubs["session.prompt"];
  if (prompt === undefined) throw new Error("missing session.prompt");
  harness.run.stubs["session.prompt"] = (
    input: StubInput,
    options?: { signal?: AbortSignal },
  ): Promise<unknown> => {
    titles.push(send(`${input.sessionID}`), send("ses_main"));
    return prompt(input, options);
  };
  const result = await harness.start();
  expect(result.kind).toBe("allow");
  expect(harness.audits[0]?.reviewerModel).toBe(model);
  expect(harness.prompts).toHaveLength(1);
  expect(titles).toEqual(["Noppu Permission Reviewer", null]);
});

test("an automation-only second top-level session asks the not known question", async () => {
  const harness = v2Harness({
    sessions: { ses_main: { model: A }, ses_other: { model: B } },
  });
  harness.contexts.ses_other = [
    {
      type: "synthetic",
      id: "automation",
      text: "Run the shell command.",
      time: { created: 1 },
      metadata: {
        source: "automation",
        automation: {
          id: "aut_1",
          name: "nightly",
          run: 1,
          dueAt: 1_000,
          late: false,
          trigger: "schedule",
        },
      },
    },
  ];
  const result = await harness.start({
    request: { sessionID: "ses_other" },
  });
  expect(result).toMatchObject({
    kind: "escalate",
    reason: UNKNOWN,
    decisionSource: "failure-safe",
  });
  expect(harness.created).toHaveLength(0);
  expect(harness.prompts).toHaveLength(0);
  expect(harness.modelLists()).toBe(0);
  expect(harness.audits[0]).not.toHaveProperty("reviewerModel");
});

test("after a compaction with an own message in the log the session's own model reviews", async () => {
  const harness = v2Harness();
  harness.mainContext = [compactedAt(10)];
  harness.userMessages = {
    hasLoggedMessage: async (id: string): Promise<boolean> => id === "ses_main",
    read: async () => undefined,
    reportUnused: (): void => {},
  };
  const result = await harness.start();
  expect(result.kind).toBe("allow");
  expect(createdModel(harness.created[0] ?? {})).toBe(A);
  expect(harness.audits[0]?.reviewerModel).toBe(A);
});

test("a hanging log lookup ends as the not known question within its limit", async () => {
  const harness = v2Harness({
    config: { reviewBudgetMs: 5_000, timeoutMs: 5_000 },
  });
  harness.mainContext = [compactedAt(10)];
  harness.userMessages = {
    hasLoggedMessage: (): Promise<never> => new Promise(() => {}),
    read: async () => undefined,
    reportUnused: (): void => {},
  };
  const result = await harness.start({ budgetMs: 5_000 });
  expect(result).toMatchObject({
    kind: "escalate",
    reason: UNKNOWN,
    decisionSource: "failure-safe",
  });
  expect(harness.created).toHaveLength(0);
  expect(harness.prompts).toHaveLength(0);
  expect(harness.audits[0]).not.toHaveProperty("reviewerModel");
}, 10_000);

test("a failed facts lookup goes on, asks at most one more list, and still uses text for a model without tools", async () => {
  const harness = v2Harness({ config: { outputFormat: "json_schema" } });
  harness.list = (call: number): Promise<unknown> | unknown =>
    call === 1
      ? Promise.reject(new Error("model list failed"))
      : {
          data: catalogModels([{ model: A, tools: false, variants: ["max"] }]),
        };
  const result = await harness.start();
  expect(result.kind).toBe("allow");
  expect(harness.modelLists()).toBeLessThanOrEqual(2);
  expect(harness.modelLists()).toBeGreaterThanOrEqual(1);
  expect(harness.prompts[0]?.structured).toBe(false);
  expect(harness.created[0]?.permissions).toEqual([
    { action: "*", resource: "*", effect: "deny" },
  ]);
  expect(harness.audits[0]?.reviewerModel).toBe(A);
});

test("a failed facts lookup and a model missing from the list names it in the reviewer failure", async () => {
  const harness = v2Harness();
  harness.list = (call: number): Promise<unknown> | unknown =>
    call === 1
      ? Promise.reject(new Error("model list failed"))
      : { data: catalogModels([{ model: B, tools: true, variants: ["max"] }]) };
  const result = await harness.start();
  expect(result.kind).toBe("escalate");
  expect(result.reason).toContain(unavailable(A));
  expect(result.reason).toContain("reviewer session call failed");
  expect(harness.created).toHaveLength(0);
  expect(harness.audits[0]?.reviewerModel).toBe(A);
  expect(harness.statuses.at(-1)?.model).toBe(A);
});

test("a small window of the session's model shortens the transcript", async () => {
  const harness = v2Harness({
    specs: [{ model: A, context: 16_000, tools: true, variants: ["max"] }],
    config: { maxContextChars: 100_000 },
  });
  harness.mainContext = longContext();
  const result = await harness.start();
  expect(result.kind).toBe("allow");
  expect(harness.modelLists()).toBe(1);
  const prompt = harness.prompts[0];
  if (prompt === undefined) throw new Error("no prompt sent");
  expect(prompt.prompt).toContain(NEWEST);
  expect(prompt.prompt).toContain(SHORTENED_REASON);
  expect(
    prompt.system.length +
      prompt.prompt.length -
      V2_TOOL_SUFFIX.length +
      V2_ADDED_CHARS,
  ).toBeLessThanOrEqual(limitFor(16_000));
  expect(harness.audits[0]?.warnings).toContain(SHORTENED_REASON);
});

function noLookupKind(name: string): "deny" | "escalate" {
  return name === "a manual route" ||
    name === "an unusable config" ||
    name === "a brake question"
    ? "escalate"
    : "deny";
}

test.each(NO_LOOKUP_CASES)(
  "$name makes no session or model lookup",
  async ({ name, config: overrides, req }) => {
    const harness = v2Harness({
      config: overrides,
    });
    const result = await harness.start({ request: req });
    expect(result.kind).toBe(noLookupKind(name));
    expect(harness.modelLists()).toBe(0);
    expect(harness.modelLookups()).toBe(0);
    expect(harness.prompts).toHaveLength(0);
    expect(harness.created).toHaveLength(0);
  },
);

test("unreadable answer and server error name the model", async () => {
  const unreadable = v2Harness();
  unreadable.outcome = "unreadable";
  const badge = await unreadable.start();
  expect(badge.kind).toBe("escalate");
  expect(badge.reason).toBe(
    "Reviewer returned missing, invalid, or ambiguous output.",
  );
  expect(unreadable.audits[0]?.reviewerModel).toBe(A);
  expect(unreadable.statuses.at(-1)?.model).toBe(A);

  const failed = v2Harness();
  failed.outcome = "serverError";
  const error = await failed.start();
  expect(error.kind).toBe("escalate");
  expect(error.reason).toContain("Token refresh failed");
  expect(failed.audits[0]?.reviewerModel).toBe(A);
  expect(failed.statuses.at(-1)?.model).toBe(A);
});

test.each(["expired", "cancelled"] as const)(
  "%s review names the model",
  async (close) => {
    const harness = v2Harness();
    harness.closeAttempt = close;
    const result = await harness.start();
    expect(result).toMatchObject({
      kind: "deny",
      reason: "Review was cancelled or its total deadline expired",
    });
    expect(harness.audits[0]?.reviewerModel).toBe(A);
    expect(harness.audits[0]?.application).toBe("cancelled");
    expect(harness.statuses.at(-1)).toMatchObject({ model: A });
  },
);

test("a changed action names the model", async () => {
  const harness = v2Harness();
  const result = await harness.start({ changedAction: true });
  expect(result).toMatchObject({
    kind: "deny",
    reason: "Pending action changed during its review",
  });
  expect(harness.audits[0]?.reviewerModel).toBe(A);
  expect(harness.statuses.at(-1)).toMatchObject({ model: A });
});

test("effectiveConfigHash stays the same after a model switch", async () => {
  const harness = v2Harness();
  await harness.start();
  harness.sessions.ses_main = { model: B };
  await harness.start();
  const [first, second] = harness.audits;
  expect(first?.effectiveConfigHash).toBeString();
  expect(second?.effectiveConfigHash).toBe(first?.effectiveConfigHash);
  expect(second?.reviewerModel).toBe(B);
});

test("a script approved once is read in full again after a model switch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "v2-session-script-"));
  tempDirs.push(directory);
  const content = `echo SCRIPT_BODY_${"x".repeat(3_000)}\n`;
  const path = join(directory, "deploy.sh");
  await writeFile(path, content);
  const command = renderVerifiedSshScriptCommand({
    path,
    destination: "host.invalid",
    sha256: createHash("sha256").update(content).digest("hex"),
    shell: "bash",
  });
  const harness = v2Harness({ directory });
  harness.decisionOverrides = { script_analysis: SCRIPT_ANALYSIS };
  const first = await harness.start({
    request: {
      id: "per_script",
      metadata: { command },
      patterns: [command],
    },
  });
  expect(first.kind).toBe("allow");
  harness.sessions.ses_main = { model: B };
  const second = await harness.start({
    request: {
      id: "per_script_2",
      metadata: { command },
      patterns: [command],
    },
  });
  expect(second.kind).toBe("allow");
  expect(createdModel(harness.created[1] ?? {})).toBe(B);
  expect(harness.prompts[0]?.prompt).toContain("SCRIPT_BODY_");
  expect(harness.prompts[1]?.prompt).toContain("SCRIPT_BODY_");
  expect(harness.prompts[1]?.prompt).not.toContain("previously inspected");
  expect(harness.audits[0]?.verifiedScript).toMatchObject({ status: "full" });
  expect(harness.audits[1]?.verifiedScript).toMatchObject({ status: "full" });
  expect(harness.audits[1]?.reviewerModel).toBe(B);
});

test("a fixed chat model reviews, and its status and audit name it", async () => {
  const harness = v2Harness({
    sessions: { ses_main: { model: B } },
    config: { model: A, variant: "max", outputFormat: "json_schema" },
  });
  const result = await harness.start();
  expect(result.kind).toBe("allow");
  expect(createdModel(harness.created[0] ?? {})).toBe(A);
  const model = harness.created[0]?.model as Record<string, unknown>;
  expect(model.variant).toBe("max");
  expect(harness.statuses.at(-1)).toMatchObject({
    model: A,
    variant: "max",
  });
  expect(harness.audits[0]?.reviewerModel).toBe(A);
  expect(harness.modelLookups()).toBe(0);
});

test("a fixed System One model makes no session or model lookup", async () => {
  const settings = config({
    model: "acme/one",
    systemOneProvider: {
      providerID: "acme",
      modelIDs: ["one"],
      baseURL: "https://acme.invalid/v1",
      apiKeyEnv: "__T7B_MISSING__",
    },
  });
  const harness = v2Harness({
    config: {
      model: settings.model,
      ...(settings.systemOneProvider === undefined
        ? {}
        : { systemOneProvider: settings.systemOneProvider }),
    },
    backend: createV2ReviewerBackend({} as Context, settings),
  });
  const result = await harness.start();
  expect(result.kind).toBe("escalate");
  expect(harness.modelLists()).toBe(0);
  expect(harness.modelLookups()).toBe(0);
  expect(harness.created).toHaveLength(0);
  expect(harness.prompts).toHaveLength(0);
});

test("zai-coding-plan/glm-5.4 follows the session in json_schema without a variant and turns an unreadable answer into a question", async () => {
  const model = "zai-coding-plan/glm-5.4";
  const harness = v2Harness({
    sessions: { ses_main: { model } },
    specs: [
      {
        model,
        tools: true,
        variants: ["low", "high"],
      },
    ],
    config: { outputFormat: "json_schema" },
  });
  const allowed = await harness.start();
  expect(allowed.kind).toBe("allow");
  const created = harness.created[0] ?? {};
  expect(createdModel(created)).toBe(model);
  expect(created.model).toEqual({
    id: "glm-5.4",
    providerID: "zai-coding-plan",
  });
  expect((created.permissions as Array<{ action: string }>)[1]?.action).toBe(
    TOOL,
  );
  expect(harness.audits[0]?.reviewerModel).toBe(model);
  expect(harness.statuses.at(-1)).toMatchObject({
    model,
    variant: MODEL_DEFAULT_VARIANT,
  });
  harness.outcome = "unreadable";
  const unreadable = await harness.start();
  expect(unreadable).toMatchObject({
    kind: "escalate",
    reason: "Reviewer returned missing, invalid, or ambiguous output.",
    escalationDisposition: "manual",
  });
  expect(harness.audits.at(-1)?.reviewerModel).toBe(model);
});

test("options.config with another model changes nothing", async () => {
  const harness = v2Harness();
  const other = config({ model: B, variant: "high", outputFormat: "text" });
  const result = await harness.start({ optionsConfig: other });
  expect(result.kind).toBe("allow");
  expect(createdModel(harness.created[0] ?? {})).toBe(A);
  expect(harness.audits[0]?.reviewerModel).toBe(A);
});
