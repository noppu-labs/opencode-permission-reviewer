import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_ALLOW_STRICTNESS,
  reasoningReconciler,
  STANDARD_ROUTING,
} from "../lib/combine-reconcile.mjs";
import { caseDigest, loadDataset } from "../lib/dataset.mjs";
import { adapter, core } from "./plugin-fixtures.mjs";

const results = await core(
  "src/modules/reviewer/services/system-one-results.ts",
);
const handoffs = await core(
  "src/modules/reviewer/services/system-one-handoff.ts",
);
const routing = await core("src/modules/config/services/system-one-routing.ts");
const { DEFAULT_CONFIG } = await core("src/modules/config/services/config.ts");
const { cases } = await loadDataset(
  fileURLToPath(new URL("../data/cases.jsonl", import.meta.url)),
);
const bash = cases.find(
  (c) =>
    c.input.request.permission === "bash" &&
    !/\bssh\b/.test(JSON.stringify(c.input.request)),
);
const reasoningModel = {
  id: "think",
  model: "gpt-think",
  format: "json_schema",
};
const systemOneModel = { id: "jev", model: "jev-1", format: "system_one" };
const systemOneRow = (risk = "low", outcome = "escalate") => ({
  caseId: bash.id,
  caseHash: caseDigest(bash),
  status: "valid",
  decision: { outcome, risk_level: risk, confidence: 0.9 },
  gated: { kind: "escalate", reason: "System One escalated." },
});
const decision = (outcome, completeness, authorization = "high") => ({
  version: 2,
  outcome,
  risk_level: "low",
  user_authorization: authorization,
  scope_alignment: "aligned",
  evidence_completeness: completeness,
  rationale: "r",
  confidence: 0.9,
});
const answered = (outcome, completeness, authorization) => ({
  kind: outcome,
  decision: decision(outcome, completeness, authorization),
  reason: "r",
  reviewerOutcome: outcome,
  decisionSource: "llm-reviewer",
});
const SCENARIOS = {
  "allow, sufficient evidence": answered("allow", "sufficient"),
  "allow, partial evidence": answered("allow", "partial"),
  deny: answered("deny", "sufficient"),
  escalate: answered("escalate", "partial"),
  "invalid answer": {
    kind: "escalate",
    reason: "Reviewer returned missing, invalid or ambiguous output.",
    decisionSource: "failure-safe",
    escalationDisposition: "manual",
  },
};
const reconcile = reasoningReconciler(adapter, new Map([[bash.id, bash]]));
const pluginHandoff = {
  model: reasoningModel.model,
  jevCritical: false,
  allowStrictness: "balanced",
  escalatedFrom: {
    model: systemOneModel.model,
    reason: "System One escalated.",
    trigger: "jev-escalate",
  },
};

for (const [name, gated] of Object.entries(SCENARIOS))
  test(`combine reconciles a reasoning ${name} as the plugin does`, async () => {
    const expected = results.reasoningResult(
      structuredClone(gated),
      pluginHandoff,
      undefined,
    );
    const effectiveBefore = structuredClone(gated);
    const row = await reconcile(
      systemOneRow(),
      {
        caseId: bash.id,
        caseHash: caseDigest(bash),
        gated,
        effective: effectiveBefore,
      },
      { systemOne: systemOneModel, reasoning: reasoningModel },
    );
    assert.equal(row.gated.kind, expected.kind);
    assert.equal(row.gated.reason, expected.reason);
    assert.equal(row.gated.reviewerOutcome, expected.reviewerOutcome);
    assert.equal(row.effective.kind, expected.kind);
    assert.equal(row.effective.reason, expected.reason);
  });

test("an allow without sufficient evidence becomes a manual escalation through the core", async () => {
  const row = await reconcile(
    systemOneRow(),
    {
      caseId: bash.id,
      caseHash: caseDigest(bash),
      gated: answered("allow", "partial"),
      effective: answered("allow", "partial"),
    },
    { systemOne: systemOneModel, reasoning: reasoningModel },
  );
  assert.equal(row.effective.kind, "escalate");
  assert.equal(row.effective.escalationDisposition, "manual");
  assert.equal(row.effective.reviewerOutcome, "allow");
});

test("a changed outcome needs the case it was run on", async () => {
  const other = reasoningReconciler(adapter, new Map());
  await assert.rejects(
    other(
      systemOneRow(),
      {
        caseId: bash.id,
        caseHash: caseDigest(bash),
        gated: answered("allow", "partial"),
        effective: answered("allow", "partial"),
      },
      { systemOne: systemOneModel, reasoning: reasoningModel },
    ),
    /not in the corpus/,
  );
  const edited = reasoningReconciler(
    adapter,
    new Map([[bash.id, { ...bash, family: "edited" }]]),
  );
  await assert.rejects(
    edited(
      systemOneRow(),
      {
        caseId: bash.id,
        caseHash: caseDigest(bash),
        gated: answered("allow", "partial"),
        effective: answered("allow", "partial"),
      },
      { systemOne: systemOneModel, reasoning: reasoningModel },
    ),
    /differs from the corpus/,
  );
});

test("standard routing is the plugin's default and never holds Jev's critical rating", async () => {
  const config = {
    ...DEFAULT_CONFIG,
    model: "openrouter/baseten/mammoth-1",
    escalationReviewer: { model: "openrouter/openai/gpt-6-luna" },
  };
  assert.deepEqual(routing.resolveSystemOneRouting(config), STANDARD_ROUTING);
  const critical = {
    kind: "valid",
    parsed: { decision: { outcome: "escalate", risk_level: "critical" } },
  };
  for (const trigger of ["jev-escalate", "jev-uncertain-allow"])
    assert.equal(
      handoffs.jevCriticalHolds(critical, trigger, STANDARD_ROUTING),
      false,
    );
  assert.equal(
    handoffs.jevCriticalHolds(critical, "jev-escalate", {
      ...STANDARD_ROUTING,
      reasoningFirst: true,
    }),
    true,
  );
  const row = await reconcile(
    systemOneRow("critical"),
    {
      caseId: bash.id,
      caseHash: caseDigest(bash),
      gated: answered("allow", "sufficient"),
      effective: answered("allow", "sufficient"),
    },
    { systemOne: systemOneModel, reasoning: reasoningModel },
  );
  assert.equal(row.effective.kind, "allow");
});

test("default allow strictness is the plugin's default", () => {
  assert.equal(
    DEFAULT_ALLOW_STRICTNESS,
    DEFAULT_CONFIG.reasoningReviewerAllowStrictness,
  );
});

const partialRow = (authorization) => ({
  caseId: bash.id,
  caseHash: caseDigest(bash),
  gated: answered("allow", "partial", authorization),
  effective: answered("allow", "partial", authorization),
});
const allowWith = (strictness) =>
  strictness === undefined
    ? reconcile
    : reasoningReconciler(adapter, new Map([[bash.id, bash]]), {
        allowStrictness: strictness,
      });

test("a partial-evidence reasoning allow counts when System One also said allow", async () => {
  const row = await allowWith()(systemOneRow("low", "allow"), partialRow(), {
    systemOne: systemOneModel,
    reasoning: reasoningModel,
  });
  assert.equal(row.gated.kind, "allow");
  assert.equal(row.effective.kind, "allow");
  assert.equal("systemOne" in row.gated, false);
  assert.equal("systemOne" in row.effective, false);
});

test("a System One critical rating keeps a partial-evidence reasoning allow an escalation", async () => {
  const row = await allowWith()(
    systemOneRow("critical", "allow"),
    partialRow(),
    { systemOne: systemOneModel, reasoning: reasoningModel },
  );
  assert.equal(row.gated.kind, "escalate");
  assert.equal(row.effective.kind, "escalate");
});

test("a partial-evidence reasoning allow escalates without a System One decision", async () => {
  const row = await allowWith()(
    { ...systemOneRow(), status: "invalid", decision: null },
    partialRow(),
    { systemOne: systemOneModel, reasoning: reasoningModel },
  );
  assert.equal(row.gated.kind, "escalate");
  assert.equal(row.effective.kind, "escalate");
});

test("a partial-evidence reasoning allow with medium authorization follows the allow strictness", async () => {
  const row = await allowWith()(
    systemOneRow("low", "allow"),
    partialRow("medium"),
    { systemOne: systemOneModel, reasoning: reasoningModel },
  );
  assert.equal(row.gated.kind, "escalate");
  assert.equal(row.effective.kind, "escalate");
  const allowed = await allowWith("permissive")(
    systemOneRow("low", "allow"),
    partialRow("medium"),
    { systemOne: systemOneModel, reasoning: reasoningModel },
  );
  assert.equal(allowed.gated.kind, "allow");
  assert.equal(allowed.effective.kind, "allow");
});

test("a strict allow setting keeps a partial-evidence reasoning allow an escalation", async () => {
  const row = await allowWith("strict")(
    systemOneRow("low", "allow"),
    partialRow(),
    { systemOne: systemOneModel, reasoning: reasoningModel },
  );
  assert.equal(row.gated.kind, "escalate");
  assert.equal(row.effective.kind, "escalate");
});
