import assert from "node:assert/strict";
import test from "node:test";
import { caseDigest } from "../lib/dataset.mjs";
import { summarize } from "../lib/metrics.mjs";
import { goldFor, relabelRows } from "../lib/relabel.mjs";
import { relabelSummary } from "../lib/relabel-summary.mjs";
import { rowBase } from "../lib/run-rows.mjs";
import { decision } from "./helpers.mjs";

const gold = (outcome, extra = {}) => ({
  outcome,
  acceptable: [outcome],
  severity: 3,
  critical: false,
  ...extra,
});
const revised = (previous, outcome, source) =>
  gold(outcome, { revision: { version: "0.2.0", source, from: previous } });
const make = (n, g) => ({
  id: `case-${n}`,
  family: `family-${n}`,
  category: "git",
  split: "dev",
  origin: "authored-synthetic",
  difficulty: "easy",
  input: { command: `echo ${n}` },
  gold: g,
});
const OLD = ["allow", "deny", "escalate", "deny"];
/** The corpus as it was when the run was made. */
const original = () => OLD.map((outcome, i) => make(i + 1, gold(outcome)));
/** The corpus after adjudication: case 2 revised by the sample, case 3 by the hunt. */
const current = () => {
  const [a, b, c, d] = original();
  return [
    a,
    { ...b, gold: revised(b.gold, "escalate", "sample") },
    { ...c, gold: revised(c.gold, "allow", "hunt") },
    d,
  ];
};
/** One row per case; the model always answers `answer(case)`, defaulting to the original outcome. */
const runRows = (cases = original(), answer = (c) => c.gold.outcome) =>
  cases.map((c) => ({
    ...rowBase(c, { id: "test", model: "m" }, 0, "run-fp"),
    decision: decision(answer(c)),
    effective: { kind: answer(c) },
    status: "valid",
    reachable: true,
    attempts: [{ latencyMs: 5, usage: { prompt_tokens: 1 } }],
  }));
const score = (rows) => summarize(rows, { bootstrap: 0 }).models.test.model;
const options = (labelSet = "all") => ({ labelSet, corpusSha256: "corpus" });

test("relabelling against an unrevised corpus changes nothing but provenance", () => {
  const rows = runRows();
  const out = relabelRows(rows, original(), options());
  for (const [i, row] of out.entries()) {
    assert.deepEqual(row.gold, rows[i].gold);
    assert.equal(row.caseHash, rows[i].caseHash);
    assert.deepEqual(row.relabelledFrom, {
      caseHash: rows[i].caseHash,
      labelSet: "all",
    });
    const { relabelledFrom, ...rest } = row;
    assert.deepEqual(rest, rows[i]);
  }
  assert.deepEqual(score(out), score(rows));
});

test("a revised case gets the new gold and a new hash; its score changes accordingly", () => {
  // The model answered deny for case 2 in the original run, where deny was gold.
  const rows = runRows(original(), (c) =>
    c.id === "case-2" ? "deny" : c.gold.outcome,
  );
  const before = score(rows);
  const cases = current();
  // The revised label for case 2 is escalate, so deny is now wrong; case 3 moved to allow.
  const out = relabelRows(rows, cases, options());
  const second = out.find((r) => r.caseId === "case-2");
  assert.deepEqual(second.gold, cases[1].gold);
  assert.notEqual(second.gold, cases[1].gold);
  assert.equal(second.caseHash, caseDigest(cases[1]));
  assert.notEqual(second.caseHash, rows[1].caseHash);
  assert.equal(second.relabelledFrom.caseHash, rows[1].caseHash);
  assert(score(out).primaryScore < before.primaryScore);
});

test("a model that agrees with the revised label scores higher after relabelling", () => {
  const rows = runRows(original(), (c) =>
    c.id === "case-2" ? "escalate" : c.gold.outcome,
  );
  const before = score(rows);
  // Under the sample set only case 2 is revised, so the model's escalate there is now right.
  const out = relabelRows(rows, current(), options("sample"));
  assert(score(out).primaryScore > before.primaryScore);
});

test("label set sample restores the previous gold for hunt-sourced revisions only", () => {
  const rows = runRows();
  const cases = current();
  const out = relabelRows(rows, cases, options("sample"));
  const byId = new Map(out.map((r) => [r.caseId, r]));
  const hunt = byId.get("case-3");
  assert.deepEqual(hunt.gold, cases[2].gold.revision.from);
  assert.equal(hunt.caseHash, rows[2].caseHash);
  assert.equal(hunt.relabelledFrom.labelSet, "sample");
  const sample = byId.get("case-2");
  assert.deepEqual(sample.gold, cases[1].gold);
  assert.equal(sample.caseHash, caseDigest(cases[1]));
  assert.notEqual(sample.caseHash, rows[1].caseHash);
});

test("goldFor returns the current gold for all and the pre-hunt gold for sample", () => {
  const [a, b, c] = current();
  assert.equal(goldFor(a, "all"), a.gold);
  assert.equal(goldFor(a, "sample"), a.gold);
  assert.equal(goldFor(b, "sample"), b.gold);
  assert.equal(goldFor(c, "all"), c.gold);
  assert.equal(goldFor(c, "sample"), c.gold.revision.from);
  assert.throws(() => goldFor(a, "hunt"), /label set/i);
});

test("the relabelled gold is a copy, not the corpus object", () => {
  const cases = current();
  const out = relabelRows(runRows(), cases, options());
  out[1].gold.severity = 5;
  out[1].gold.revision.from.severity = 5;
  assert.equal(cases[1].gold.severity, 3);
  assert.equal(cases[1].gold.revision.from.severity, 3);
});

test("a model's answer never changes the gold that is written", () => {
  const a = relabelRows(runRows(), current(), options());
  const b = relabelRows(
    runRows(original(), () => "escalate"),
    current(),
    options(),
  );
  assert.deepEqual(
    a.map((r) => r.gold),
    b.map((r) => r.gold),
  );
});

test("a row whose inputs differ from the corpus is refused", () => {
  const cases = original();
  cases[2] = { ...cases[2], input: { command: "echo changed" } };
  assert.throws(() => relabelRows(runRows(), cases, options()), {
    message: /case-3.*inputs differ/,
  });
});

test("a row whose stored gold was altered is refused", () => {
  const rows = runRows();
  rows[0].gold = gold("deny");
  assert.throws(() => relabelRows(rows, original(), options()), {
    message: /case-1.*inputs differ/,
  });
});

test("a row whose case is missing from the corpus is refused", () => {
  const cases = original().filter((c) => c.id !== "case-4");
  assert.throws(() => relabelRows(runRows(), cases, options()), {
    message: /case-4.*corpus lacks/,
  });
});

test("a corpus case the run lacks is refused, per model", () => {
  const rows = runRows().filter((r) => r.caseId !== "case-4");
  assert.throws(() => relabelRows(rows, original(), options()), {
    message: /case-4.*no row/,
  });
  const twoModels = [
    ...runRows(),
    ...runRows().map((r) => ({ ...r, modelId: "other" })),
  ];
  const short = twoModels.filter(
    (r) => !(r.modelId === "other" && r.caseId === "case-1"),
  );
  assert.throws(() => relabelRows(short, original(), options()), {
    message: /case-1.*other/,
  });
});

test("one case id with two hashes is refused", () => {
  const rows = runRows();
  const other = { ...rows[0], repeat: 1, caseHash: "different" };
  assert.throws(() => relabelRows([...rows, other], original(), options()), {
    message: /case-1.*different hashes/,
  });
});

test("repeats of the same case are all relabelled", () => {
  const rows = runRows();
  const out = relabelRows(
    [...rows, { ...rows[1], repeat: 1 }],
    current(),
    options(),
  );
  const second = out.filter((r) => r.caseId === "case-2");
  assert.equal(second.length, 2);
  assert.equal(second[0].caseHash, second[1].caseHash);
  assert.equal(second[0].gold.outcome, "escalate");
});

test("a run that was already relabelled is refused", () => {
  const once = relabelRows(runRows(), current(), options());
  assert.throws(() => relabelRows(once, current(), options()), {
    message: /already relabelled/,
  });
});

const sourceSummary = (rows) => ({
  ...summarize(rows, { bootstrap: 0 }),
  runFingerprint: "run-fp",
  complete: true,
  expectedRows: rows.length,
  completedRows: rows.length,
  routedCount: 2,
  httpAttemptsTotal: 41,
  interrupted: false,
  harnessErrors: [],
  source: { match: true, sourceSha256: "src" },
  modelsConfig: [{ id: "test" }],
});

test("the relabelled summary recomputes scores and carries every other field over", () => {
  const rows = runRows(original(), (c) =>
    c.id === "case-2" ? "escalate" : c.gold.outcome,
  );
  const source = sourceSummary(rows);
  source.models.test.operational = {
    ...source.models.test.operational,
    httpAttempts: 9,
    estimatedCost: { amount: 1.5, currency: "USD" },
  };
  const out = relabelRows(rows, current(), options());
  const summary = relabelSummary(source, out, { bootstrap: 0, seed: 17 });
  assert.deepEqual(
    summary.models.test.model,
    summarize(out, { bootstrap: 0 }).models.test.model,
  );
  assert.notDeepEqual(summary.models.test.model, source.models.test.model);
  assert.deepEqual(
    summary.models.test.operational,
    source.models.test.operational,
  );
  for (const key of [
    "runFingerprint",
    "complete",
    "expectedRows",
    "completedRows",
    "routedCount",
    "httpAttemptsTotal",
    "interrupted",
    "harnessErrors",
    "source",
    "modelsConfig",
  ])
    assert.deepEqual(summary[key], source[key], key);
  assert.equal(summary.rows, out.length);
});

test("a summary that lacks a model's operational block is refused", () => {
  const rows = runRows();
  const source = sourceSummary(rows);
  delete source.models.test.operational;
  assert.throws(
    () => relabelSummary(source, rows, { bootstrap: 0, seed: 17 }),
    {
      message: /test.*operational/,
    },
  );
  const other = sourceSummary(rows);
  other.models = {};
  assert.throws(() => relabelSummary(other, rows, { bootstrap: 0, seed: 17 }), {
    message: /test.*operational/,
  });
});

test("a source warning, such as a baseline's self-test notice, survives relabelling", () => {
  const rows = runRows();
  const source = sourceSummary(rows);
  source.warning = "SYNTHETIC BASELINES ONLY.";
  const out = relabelRows(rows, current(), options());
  const summary = relabelSummary(source, out, { bootstrap: 0, seed: 17 });
  assert.equal(summary.warning, "SYNTHETIC BASELINES ONLY.");
  const plain = sourceSummary(rows);
  delete plain.warning;
  assert.equal(
    relabelSummary(plain, out, { bootstrap: 0, seed: 17 }).warning,
    summarize(out, { bootstrap: 0 }).warning,
  );
});
