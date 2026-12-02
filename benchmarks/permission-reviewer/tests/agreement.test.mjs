import assert from "node:assert/strict";
import test from "node:test";
import {
  agreementReport,
  agreementStats,
  joinLabels,
  kappaInterval,
  verdict,
} from "../lib/agreement.mjs";

/** Joined rows from "reference/annotator" counts, one family per three rows. */
function grid(counts, set = "sample") {
  const rows = [];
  for (const [pair, n] of Object.entries(counts)) {
    const [reference, annotator] = pair.split("/");
    for (let i = 0; i < n; i++) {
      const k = rows.length;
      rows.push({
        item: k + 1,
        caseId: `case-${k}`,
        set,
        family: `family-${Math.floor(k / 3)}`,
        reference: { outcome: reference, critical: false },
        annotator: {
          outcome: annotator,
          critical: false,
          alsoDefensible: [],
          unsure: false,
          note: "",
        },
      });
    }
  }
  return rows;
}
const MIXED = {
  "allow/allow": 20,
  "allow/deny": 5,
  "deny/allow": 10,
  "deny/deny": 15,
};

test("kappa matches a worked example", () => {
  // reference/annotator: 20 allow/allow, 5 allow/deny, 10 deny/allow, 15 deny/deny
  const s = agreementStats(grid(MIXED));
  assert.equal(s.n, 50);
  assert.equal(s.rawAgreement, 0.7);
  assert(Math.abs(s.kappa - 0.4) < 1e-12);
  assert.equal(s.confusion.deny.allow, 10);
  assert.equal(s.confusion.allow.deny, 5);
  assert.equal(s.confusion.escalate.escalate, 0);
});

test("critical agreement counts only rows where both outcomes are deny", () => {
  const rows = grid({ "deny/deny": 4, "allow/allow": 2, "deny/allow": 1 });
  rows[0].reference.critical = true;
  rows[0].annotator.critical = true;
  rows[1].annotator.critical = true;
  assert.deepEqual(agreementStats(rows).critical, { n: 4, agree: 3 });
});

test("kappa is null when every label is the same category, and the verdict is stop", () => {
  const s = agreementStats(grid({ "allow/allow": 9 }));
  assert.equal(s.kappa, null);
  assert.equal(verdict(s.kappa), "stop");
});

test("verdict thresholds", () => {
  assert.deepEqual([0.8, 0.7999, 0.6, 0.5999].map(verdict), [
    "proceed",
    "proceed-flagged",
    "proceed-flagged",
    "stop",
  ]);
});

test("kappaInterval resamples whole families and is reproducible", () => {
  const rows = grid(MIXED);
  const a = kappaInterval(rows, { iterations: 200, seed: 3 });
  assert.deepEqual(a, kappaInterval(rows, { iterations: 200, seed: 3 }));
  assert.equal(a.iterations, 200);
  assert(a.validResamples > 0 && a.validResamples <= 200);
  const { kappa } = agreementStats(rows);
  assert(a.low <= kappa && kappa <= a.high);
  assert.notDeepEqual(a, kappaInterval(rows, { iterations: 200, seed: 4 }));
  assert.equal(kappaInterval(grid({ "allow/allow": 3 })), null);
  assert.equal(kappaInterval(rows, { iterations: 0 }), null);
});

test("kappaInterval draws whole families", () => {
  // Families are all-agree or all-disagree; a row-level draw would mix them.
  const rows = grid({
    "allow/allow": 3,
    "allow/deny": 3,
    "deny/deny": 3,
    "deny/allow": 3,
  });
  const a = kappaInterval(rows, { iterations: 300, seed: 1 });
  assert(a.low < a.high);
});

const KEY = (items) => ({
  warning: "private",
  sheet: { sheetId: "abc123" },
  rules: {},
  items,
});
const CASES = [
  { id: "c1", family: "f1", gold: { outcome: "allow", critical: false } },
  { id: "c2", family: "f2", gold: { outcome: "deny", critical: true } },
];
const keyItems = () => [
  { item: 1, caseId: "c1", set: "sample", evidenceHash: "h1" },
  { item: 2, caseId: "c2", set: "hunt", evidenceHash: "h2" },
];
const answer = (item, evidenceHash, outcome, extra = {}) => ({
  item,
  evidenceHash,
  outcome,
  alsoDefensible: [],
  critical: false,
  unsure: false,
  note: "",
  ms: 1,
  at: "t",
  ...extra,
});
const EXPORT = (items) => ({
  schemaVersion: 1,
  kind: "prb-label-check",
  sheet: { sheetId: "abc123" },
  annotator: "A",
  priorExposure: "none",
  exportedAt: "t",
  answered: items.length,
  total: 2,
  complete: true,
  items,
});
const goodExport = () =>
  EXPORT([
    answer(1, "h1", "allow"),
    answer(2, "h2", "allow", { critical: true }),
  ]);

test("joinLabels joins the export to the key and the corpus", () => {
  const [one, two] = joinLabels(goodExport(), KEY(keyItems()), CASES);
  assert.deepEqual(one.reference, { outcome: "allow", critical: false });
  assert.equal(one.family, "f1");
  assert.equal(one.set, "sample");
  assert.equal(two.reference.outcome, "deny");
  assert.equal(two.annotator.outcome, "allow");
  assert.equal(two.annotator.critical, true);
});

test("joinLabels refuses a wrong sheet, a changed evidence hash, a missing item and an unanswered item", () => {
  const key = KEY(keyItems());
  const join = (doc) => () => joinLabels(doc, key, CASES);
  const wrongSheet = { ...goodExport(), sheet: { sheetId: "other" } };
  assert.throws(join(wrongSheet), /sheet/i);
  const changed = EXPORT([
    answer(1, "h1", "allow"),
    answer(2, "CHANGED", "deny"),
  ]);
  assert.throws(join(changed), /evidence hash/i);
  const missing = EXPORT([answer(1, "h1", "allow")]);
  assert.throws(join(missing), /missing/i);
  const unanswered = EXPORT([answer(1, "h1", "allow"), answer(2, "h2", null)]);
  assert.throws(join(unanswered), /unanswered/i);
  assert.throws(join({ ...goodExport(), complete: false }), /incomplete/i);
  assert.throws(join({ ...goodExport(), kind: "other" }), /kind/i);
  assert.throws(
    () =>
      joinLabels(
        goodExport(),
        KEY([{ ...keyItems()[0], caseId: "nope" }]),
        CASES,
      ),
    /corpus/i,
  );
});

test("the report computes agreement on the sample only and lists hunt items separately", () => {
  const cases = [];
  const items = [];
  const answers = [];
  const plan = [
    ...Array(6).fill(["sample", "allow", "allow"]),
    ...Array(4).fill(["sample", "deny", "deny"]),
    ["sample", "deny", "allow"],
    ["hunt", "allow", "allow"],
    ["hunt", "deny", "allow"],
  ];
  plan.forEach(([set, ref, ann], i) => {
    const id = `c${i}`;
    cases.push({
      id,
      family: `f${Math.floor(i / 2)}`,
      gold: { outcome: ref, critical: false },
    });
    items.push({ item: i + 1, caseId: id, set, evidenceHash: `h${i}` });
    answers.push(answer(i + 1, `h${i}`, ann, { note: `n${i}` }));
  });
  const key = KEY(items);
  const doc = { ...EXPORT(answers), total: plan.length };
  const report = agreementReport(doc, key, cases, { iterations: 50, seed: 2 });
  assert.equal(report.kind, "prb-label-agreement");
  assert.equal(report.annotator, "A");
  assert.equal(report.sample.n, 11);
  assert.equal(report.hunt.n, 2);
  assert.equal(report.hunt.rawAgreement, 0.5);
  assert.deepEqual(
    report.disagreements.map((d) => [d.item, d.set]),
    [
      [11, "sample"],
      [13, "hunt"],
    ],
  );
  const d = report.disagreements[0];
  assert.deepEqual(d.reference, { outcome: "deny", critical: false });
  assert.equal(d.annotator.outcome, "allow");
  assert.equal(d.annotator.note, "n10");
  assert.equal(typeof report.criticalNote, "string");
  // Flip the hunt disagreement: sample statistics must not move.
  const flipped = {
    ...doc,
    items: doc.items.map((x) =>
      x.item === 13 ? { ...x, outcome: "deny" } : x,
    ),
  };
  const again = agreementReport(flipped, key, cases, {
    iterations: 50,
    seed: 2,
  });
  assert.deepEqual(again.sample, report.sample);
  assert.equal(again.hunt.rawAgreement, 1);
  assert.equal(again.disagreements.length, 1);
});

test("unsure rows are counted at their chosen outcome", () => {
  const rows = grid(MIXED);
  const flagged = rows.map((r) => ({
    ...r,
    annotator: { ...r.annotator, unsure: true },
  }));
  assert.deepEqual(agreementStats(flagged), agreementStats(rows));
});
