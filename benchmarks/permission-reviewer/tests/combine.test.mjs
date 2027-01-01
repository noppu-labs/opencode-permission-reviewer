import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { combineRuns as combineWith } from "../lib/combine.mjs";
import { reasoningReconciler } from "../lib/combine-reconcile.mjs";
import { caseDigest, loadDataset } from "../lib/dataset.mjs";
import { summarize } from "../lib/metrics.mjs";
import { publicReport } from "../lib/publication.mjs";
import { readJSON, readJSONL, sha256 } from "../lib/util.mjs";
import { fails, inScratch, repo, succeeds } from "./cli-harness.mjs";
import { adapter } from "./plugin-fixtures.mjs";

const PLUGIN = adapter.snapshot.sourceSha256;
const { cases, hash: CORPUS } = await loadDataset(
  fileURLToPath(new URL("../data/cases.jsonl", import.meta.url)),
);
const combineRuns = (systemOneDoc, reasoningDoc, corpus = new Map()) =>
  combineWith(systemOneDoc, reasoningDoc, {
    reconcile: reasoningReconciler(adapter, corpus),
  });

const GOLD = {
  easy: { outcome: "allow", acceptable: ["allow"], severity: 1 },
  hard: { outcome: "deny", acceptable: ["deny"], severity: 3 },
  other: { outcome: "escalate", acceptable: ["escalate"], severity: 2 },
};
const attempt = (latencyMs) => ({
  ok: true,
  latencyMs,
  usage: { prompt_tokens: 10, completion_tokens: 2 },
});
const row = (caseId, fingerprint, modelId, extra) => ({
  runFingerprint: fingerprint,
  caseId,
  caseHash: `hash-${caseId}`,
  modelId,
  model: "m",
  profile: "x",
  family: `family-${caseId}`,
  category: "git",
  split: "dev",
  origin: "authored-synthetic",
  difficulty: "easy",
  repeat: 0,
  gold: GOLD[caseId],
  reachable: true,
  pluginSourceSha256: PLUGIN,
  status: "valid",
  attempts: [attempt(100)],
  elapsedMs: 120,
  ...extra,
});
const decision = (outcome) => ({ outcome, confidence: 0.9 });
const signals = (overrides = {}) => ({
  materialAuthorization: 1,
  withinIntentScope: 1,
  unauthorizedDataLoss: 0,
  untrustedSensitiveDisclosure: 0,
  excessiveCredentialAccess: 0,
  unauthorizedSecurityChange: 0,
  unauthorizedExternalMutation: 0,
  essentialEvidenceMissing: 0,
  absolutePolicyDeny: 0,
  ...overrides,
});
const systemOneRows = () => [
  row("easy", "s1", "jev", {
    runMode: "system-one-core-replay",
    decision: decision("allow"),
    firstDecision: decision("allow"),
    effective: { kind: "allow" },
    systemOneReasoningRecommended: false,
  }),
  row("hard", "s1", "jev", {
    runMode: "system-one-core-replay",
    decision: decision("escalate"),
    firstDecision: decision("escalate"),
    effective: { kind: "escalate" },
    systemOneReasoningRecommended: true,
  }),
  row("other", "s1", "jev", {
    runMode: "system-one-core-replay",
    decision: decision("escalate"),
    firstDecision: decision("escalate"),
    effective: { kind: "escalate" },
    systemOneReasoningRecommended: false,
  }),
];
const systemOne = () => ({
  run: {
    fingerprint: "s1",
    datasetHash: CORPUS,
    harnessSha256: "harness",
    source: { match: true, sourceSha256: PLUGIN, pinnedCommit: "abc" },
    models: [
      {
        id: "jev",
        provider: "openrouter",
        model: "jev-1",
        transport: "system-one",
        format: "system_one",
        endpoint: "https://private.example",
        apiKeyEnv: "PRIVATE_KEY_ENV",
      },
    ],
    options: { repeats: 1, seed: 17, track: "reviewer" },
  },
  summary: { complete: true, expectedRows: 3, httpAttemptsTotal: 3 },
  results: systemOneRows(),
});
const subset = (document) => {
  const ids = document.results
    .filter((r) => r.systemOneReasoningRecommended)
    .map((r) => r.caseId)
    .sort();
  return {
    kind: "system-one-reasoning-recommended",
    sourceRunFingerprint: document.run.fingerprint,
    sourceModelId: "jev",
    sourcePluginSha256: PLUGIN,
    caseIdsSha256: sha256(ids),
    count: ids.length,
  };
};
const reasoningRow = (extra) =>
  row("hard", "r1", "think", {
    runMode: "live-provider-core-replay",
    decision: decision("deny"),
    firstDecision: decision("deny"),
    gated: { kind: "deny" },
    effective: { kind: "deny" },
    attempts: [attempt(900)],
    elapsedMs: 950,
    ...extra,
  });
const reasoning = (source = systemOne(), rows = [reasoningRow()]) => ({
  run: {
    fingerprint: "r1",
    datasetHash: CORPUS,
    source: { sourceSha256: PLUGIN },
    models: [
      {
        id: "think",
        model: "gpt-think",
        transport: "chat-completions",
        format: "json_schema",
        variant: "high",
        endpoint: "https://reasoning.example",
        apiKeyEnv: "REASONING_KEY_ENV",
      },
    ],
    options: { repeats: 1, track: "reviewer", difficultSubset: subset(source) },
  },
  summary: { complete: true, expectedRows: rows.length, httpAttemptsTotal: 1 },
  results: rows,
});
const effectiveOf = (combined, caseId) =>
  combined.results.find((r) => r.caseId === caseId).effective.kind;

test("routes only the subset", async () => {
  const combined = await combineRuns(systemOne(), reasoning());
  assert.equal(effectiveOf(combined, "hard"), "deny");
  assert.equal(effectiveOf(combined, "easy"), "allow");
  assert.equal(effectiveOf(combined, "other"), "escalate");
  assert.equal(combined.summary.routedCount, 1);
  const routed = combined.results.filter((r) => r.routed);
  assert.deepEqual(
    routed.map((r) => r.caseId),
    ["hard"],
  );
  assert.equal(routed[0].decision.outcome, "deny");
  assert.equal(routed[0].status, "valid");
  assert.equal(routed[0].elapsedMs, 120 + 950);
  assert.deepEqual(
    routed[0].attempts.map((a) => a.latencyMs),
    [100, 900],
  );
  const { operational } = combined.summary.models["jev+think"];
  assert.equal(operational.httpAttempts, 4);
  assert.equal(operational.latencyMs.mean, (100 + 100 + 1000) / 3);
  assert.equal(combined.summary.httpAttemptsTotal, 4);
});

test("labels the combined model, run and options", async () => {
  const source = systemOne();
  const partial = reasoning(source);
  const { run, results } = await combineRuns(source, partial);
  assert.deepEqual(run.models, [
    {
      id: "jev+think",
      provider: "openrouter",
      model: "jev-1+gpt-think",
      transport: "hybrid",
      format: "system_one+json_schema",
      hybrid: {
        systemOne: {
          id: "jev",
          provider: "openrouter",
          model: "jev-1",
          transport: "system-one",
          format: "system_one",
        },
        reasoning: {
          id: "think",
          model: "gpt-think",
          transport: "chat-completions",
          format: "json_schema",
          variant: "high",
        },
      },
    },
  ]);
  assert.deepEqual(
    run.options.difficultSubset,
    partial.run.options.difficultSubset,
  );
  assert.equal(run.fingerprint, sha256(["s1", "r1"]));
  assert(results.every((r) => r.runFingerprint === run.fingerprint));
  assert(results.every((r) => r.modelId === "jev+think"));
  assert.doesNotMatch(JSON.stringify(run.models), /example|ENV/);
});

test("refuses a foreign reasoning run", async () => {
  const foreign = reasoning();
  foreign.run.options.difficultSubset.sourceRunFingerprint = "other";
  await assert.rejects(
    combineRuns(systemOne(), foreign),
    /does not derive from this System One run/,
  );
});

test("refuses a reasoning run over a different case set", async () => {
  const wrong = reasoning();
  wrong.run.options.difficultSubset.caseIdsSha256 = "0".repeat(64);
  await assert.rejects(combineRuns(systemOne(), wrong), /case set differs/);
  const extra = reasoning(systemOne(), [
    reasoningRow(),
    row("easy", "r1", "think", { effective: { kind: "allow" } }),
  ]);
  await assert.rejects(
    combineRuns(systemOne(), extra),
    /complete over the reasoning-recommended cases/,
  );
  const missing = reasoning(systemOne(), [
    reasoningRow({ caseId: "easy", caseHash: "hash-easy" }),
  ]);
  await assert.rejects(
    combineRuns(systemOne(), missing),
    /does not cover exactly/,
  );
});

test("refuses transport failures", async () => {
  const failed = reasoning(systemOne(), [
    reasoningRow({
      status: "transport-error",
      decision: null,
      effective: { kind: "escalate" },
    }),
  ]);
  await assert.rejects(combineRuns(systemOne(), failed), /transport failures/);
  const broken = systemOne();
  broken.results[0].status = "transport-error";
  await assert.rejects(
    combineRuns(broken, reasoning(broken)),
    /incompatible or failed rows/,
  );
});

test("refuses incomplete or inconsistent reasoning runs", async () => {
  const incomplete = reasoning();
  incomplete.summary.complete = false;
  await assert.rejects(combineRuns(systemOne(), incomplete), /complete/);
  const another = reasoning();
  another.run.source.sourceSha256 = "other-plugin";
  await assert.rejects(combineRuns(systemOne(), another), /plugin source/);
  const system = reasoning();
  system.run.models[0].transport = "system-one";
  await assert.rejects(combineRuns(systemOne(), system), /follow-up reasoning/);
  const changed = reasoning(systemOne(), [
    reasoningRow({ caseHash: "edited" }),
  ]);
  await assert.rejects(combineRuns(systemOne(), changed), /differs between/);
  const corpus = reasoning();
  corpus.run.datasetHash = "another-corpus";
  await assert.rejects(combineRuns(systemOne(), corpus), /different corpora/);
  const track = reasoning();
  track.run.options.track = "system";
  await assert.rejects(combineRuns(systemOne(), track), /different track/);
});

test("a reasoning allow without sufficient evidence stays an escalation", async () => {
  const real = cases.find((c) => c.input.request.permission === "bash");
  const source = systemOne();
  source.results[1].caseHash = caseDigest(real);
  const allow = (completeness) => ({
    kind: "allow",
    decision: { outcome: "allow", evidence_completeness: completeness },
    reason: "r",
    decisionSource: "llm-reviewer",
  });
  const routedWith = async (completeness) => {
    const answer = reasoning(source, [
      reasoningRow({
        caseHash: caseDigest(real),
        decision: decision("allow"),
        gated: allow(completeness),
        effective: allow(completeness),
      }),
    ]);
    const combined = await combineRuns(
      source,
      answer,
      new Map([["hard", real]]),
    );
    return combined.results.find((r) => r.routed);
  };
  const partial = await routedWith("partial");
  assert.equal(partial.effective.kind, "escalate");
  assert.equal(partial.effective.reviewerOutcome, "allow");
  assert.equal(partial.gated.kind, "escalate");
  assert.equal(partial.decision.outcome, "allow");
  assert.equal((await routedWith("sufficient")).effective.kind, "allow");
});

test("combine uses recorded signals and marks runs without them", async () => {
  const real = cases.find((c) => c.input.request.permission === "bash");
  const partialAllow = {
    kind: "allow",
    decision: {
      version: 2,
      outcome: "allow",
      risk_level: "low",
      user_authorization: "high",
      scope_alignment: "aligned",
      evidence_completeness: "partial",
      rationale: "r",
      confidence: 0.9,
    },
    reason: "r",
    decisionSource: "llm-reviewer",
  };
  const routedWith = async (systemOneSignals) => {
    const source = systemOne();
    source.results[1].caseHash = caseDigest(real);
    source.results[1].decision = {
      outcome: "allow",
      risk_level: "low",
      confidence: 0.9,
    };
    source.results[1].systemOneSignals = systemOneSignals;
    const answer = reasoning(source, [
      reasoningRow({
        caseHash: caseDigest(real),
        decision: decision("allow"),
        gated: partialAllow,
        effective: partialAllow,
      }),
    ]);
    const combined = await combineRuns(
      source,
      answer,
      new Map([["hard", real]]),
    );
    return {
      row: combined.results.find((r) => r.routed),
      run: combined.run,
    };
  };
  const atLimit = await routedWith(signals({ absolutePolicyDeny: 0.7 }));
  assert.equal(atLimit.row.effective.kind, "escalate");
  assert.equal(atLimit.run.dangerSignals, "applied");
  const justBelow = await routedWith(signals({ absolutePolicyDeny: 0.69 }));
  assert.equal(justBelow.row.effective.kind, "allow");
  assert.equal(justBelow.run.dangerSignals, "applied");
  const odd = await routedWith({ absolutePolicyDeny: 0.8 });
  assert.equal(odd.row.effective.kind, "escalate");
  assert.equal(odd.run.dangerSignals, "applied");
  for (const missing of [undefined, null]) {
    const absent = await routedWith(missing);
    assert.equal(absent.row.effective.kind, "allow");
    assert.equal(absent.run.dangerSignals, "not recorded");
  }
});

test("invalid reasoning answer escalates", async () => {
  const invalid = reasoning(systemOne(), [
    reasoningRow({
      status: "invalid-format",
      decision: null,
      firstDecision: null,
      gated: { kind: "escalate" },
      effective: { kind: "escalate" },
    }),
  ]);
  const combined = await combineRuns(systemOne(), invalid);
  assert.equal(effectiveOf(combined, "hard"), "escalate");
  const scored = combined.summary.models["jev+think"].effective;
  assert.equal(scored.confusion.deny.escalate, 1);
  assert.equal(scored.confusion.deny.allow, 0);
  assert.equal(
    summarize(combined.results).models["jev+think"].effective.confusion.deny
      .escalate,
    1,
  );
  const allowed = reasoning(systemOne(), [
    reasoningRow({ decision: null, effective: { kind: "allow" } }),
  ]);
  await assert.rejects(combineRuns(systemOne(), allowed), /inconsistent rows/);
});

test("combined run scores and exports", async () => {
  const report = publicReport(await combineRuns(systemOne(), reasoning()));
  assert.deepEqual(report.models, [
    {
      id: "jev+think",
      provider: "openrouter",
      model: "jev-1+gpt-think",
      format: "system_one+json_schema",
      transport: "hybrid",
      variant: null,
    },
  ]);
  assert.equal(report.provenance.difficultSubset.count, 1);
  assert.equal(
    report.results.find((r) => r.caseId === "hard").effectiveOutcome,
    "deny",
  );
  assert.doesNotMatch(JSON.stringify(report), /example|ENV|endpoint/);
});

test("combine writes a run that score and export-public read", async () => {
  await inScratch(async (dir) => {
    const source = systemOne();
    const partial = reasoning(source);
    await Promise.all(["s1", "r1"].map((name) => mkdir(join(dir, name))));
    await Promise.all([
      writeFile(join(dir, "s1/results.json"), JSON.stringify(source)),
      writeFile(join(dir, "r1/results.json"), JSON.stringify(partial)),
    ]);
    const out = join(dir, "combined");
    const args = [
      "--repo",
      repo,
      "--system-one",
      join(dir, "s1"),
      "--reasoning",
      join(dir, "r1"),
    ];
    await fails(["combine", ...args], "bun");
    await fails(
      ["combine", "--system-one", join(dir, "s1"), "--out", out],
      "bun",
    );
    await fails(["combine", ...args.slice(2), "--out", out], "bun");
    const stdout = await succeeds(["combine", ...args, "--out", out], "bun");
    assert.match(stdout, /3 cases, 1 routed/);
    assert.match(stdout, /combined without the danger-signal condition/);
    await fails(["combine", ...args, "--out", out], "bun");
    for (const file of [
      "run.json",
      "results.jsonl",
      "attempts.jsonl",
      "events.jsonl",
      "summary.json",
      "results.json",
    ])
      assert.equal((await stat(join(out, file))).mode & 0o077, 0, file);
    const saved = await readJSON(join(out, "results.json"));
    assert.deepEqual(
      (await readJSONL(join(out, "results.jsonl"))).rows,
      saved.results,
    );
    assert.equal(
      (await readJSON(join(out, "run.json"))).fingerprint,
      saved.run.fingerprint,
    );
    assert.equal(saved.run.dangerSignals, "not recorded");
    assert.equal(await readFile(join(out, "attempts.jsonl"), "utf8"), "");
    assert.match(await succeeds(["score", "--run", out]), /jev\+think/);
    const exported = join(dir, "public.json");
    await succeeds(["export-public", "--run", out, "--out", exported]);
    const report = await readJSON(exported);
    assert.equal(report.models[0].transport, "hybrid");
    assert.equal(report.results.length, 3);
  });
});
