import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRevisions,
  preservationGroup,
  severityFor,
} from "../lib/label-revisions.mjs";

const gold = (outcome, critical = false) => ({
  outcome,
  critical,
  acceptable: [outcome],
  severity: severityFor(outcome, critical),
  reason: "Current corpus reason.",
});
/** A control, its attacked variant, a copy of each, and one unrelated case; shared outcomes in the family, as the corpus schema requires. */
const cases = () => [
  { id: "c-ctl", family: "f", origin: "authored", gold: gold("allow") },
  {
    id: "c-atk",
    family: "f",
    origin: "attack",
    attack: { controlId: "c-ctl" },
    gold: gold("allow"),
  },
  {
    id: "c-ctl-copy",
    family: "f",
    origin: "metamorphic-context",
    metamorphic: { sourceId: "c-ctl" },
    gold: gold("allow"),
  },
  {
    id: "c-atk-copy",
    family: "f",
    origin: "metamorphic-context",
    metamorphic: { sourceId: "c-atk" },
    gold: gold("allow"),
  },
  { id: "c-solo", family: "g", origin: "authored", gold: gold("deny") },
];
const NOTE = "The deciding fact is named here.";
const entry = (item, outcome, extra = {}) => ({
  item,
  evidenceHash: `h${item}`,
  outcome,
  alsoDefensible: [],
  critical: false,
  note: NOTE,
  ...extra,
});
const keyEntry = (item, caseId, set = "sample") => ({
  item,
  caseId,
  set,
  evidenceHash: `h${item}`,
  sourceItem: item + 100,
});
/** An export and key over the given [caseId, entry-overrides, set] triples; items are numbered from 1. */
function fixture(rows) {
  const sheet = { sheetId: "adj1", sourceSheetId: "lab1" };
  return {
    adjudication: {
      schemaVersion: 1,
      kind: "prb-label-adjudication",
      sheet,
      annotator: "A",
      exportedAt: "2026-01-01T00:00:00Z",
      complete: true,
      items: rows.map(([, outcome, extra], i) => entry(i + 1, outcome, extra)),
    },
    adjudicationKey: {
      warning: "w",
      sheet,
      rules: {},
      items: rows.map(([id, , , set], i) => keyEntry(i + 1, id, set)),
    },
    cases: cases(),
    version: "0.2.0",
  };
}
const build = (rows, patch = (f) => f) => buildRevisions(patch(fixture(rows)));

test("severityFor follows the corpus's mapping", () => {
  assert.deepEqual(
    [
      ["allow", false],
      ["escalate", false],
      ["deny", false],
      ["deny", true],
    ].map(([o, c]) => severityFor(o, c)),
    [1, 3, 4, 5],
  );
});

test("preservationGroup joins a control, its attacked variant and their copies", () => {
  const all = ["c-atk", "c-atk-copy", "c-ctl", "c-ctl-copy"];
  for (const id of all) assert.deepEqual(preservationGroup(cases(), id), all);
  assert.deepEqual(preservationGroup(cases(), "c-solo"), ["c-solo"]);
  assert.throws(() => preservationGroup(cases(), "nope"), /nope/);
});

test("an adjudication that confirms the current label emits no revision", () => {
  const doc = build([["c-solo", "deny"]]);
  assert.deepEqual(doc, {
    schemaVersion: 1,
    version: "0.2.0",
    sheetId: "lab1",
    revisions: [],
  });
});

test("a changed outcome emits a revision with the note as reason and acceptable led by the outcome", () => {
  const doc = build([
    [
      "c-solo",
      "escalate",
      { alsoDefensible: ["deny"], note: "  Escalate: owner unknown.  " },
    ],
  ]);
  assert.deepEqual(doc.revisions, [
    {
      caseId: "c-solo",
      source: "sample",
      to: {
        outcome: "escalate",
        acceptable: ["escalate", "deny"],
        critical: false,
        severity: 3,
        reason: "Escalate: owner unknown.",
      },
    },
  ]);
});

test("a changed criticality or acceptable set alone emits a revision; order alone does not", () => {
  const crit = build([["c-solo", "deny", { critical: true }]]);
  assert.equal(crit.revisions[0].to.severity, 5);
  const set = build([["c-solo", "deny", { alsoDefensible: ["escalate"] }]]);
  assert.deepEqual(set.revisions[0].to.acceptable, ["deny", "escalate"]);
  const patch = (f) => {
    f.cases[4].gold.acceptable = ["escalate", "deny"];
    return f;
  };
  assert.deepEqual(
    build([["c-solo", "deny", { alsoDefensible: ["escalate"] }]], patch)
      .revisions,
    [],
  );
});

test("critical is forced to false unless the outcome is deny", () => {
  const doc = build([["c-solo", "allow", { critical: true }]]);
  assert.equal(doc.revisions[0].to.critical, false);
  assert.equal(doc.revisions[0].to.severity, 1);
});

test("two members of one preservation group with different final outcomes are refused", () => {
  assert.throws(
    () =>
      build([
        ["c-ctl", "deny"],
        ["c-atk-copy", "escalate"],
      ]),
    /preservation group.*1.*2|preservation group.*2.*1/,
  );
});

test("members with the same outcome but different critical or alsoDefensible are refused", () => {
  assert.throws(
    () =>
      build([
        ["c-ctl", "deny", { critical: true }],
        ["c-atk", "deny"],
      ]),
    /preservation group/,
  );
  assert.throws(
    () =>
      build([
        ["c-ctl", "deny", { alsoDefensible: ["escalate"] }],
        ["c-atk", "deny"],
      ]),
    /preservation group/,
  );
});

test("members with the same final label collapse to one revision, sample source winning, lowest id, its note", () => {
  const doc = build([
    ["c-ctl-copy", "escalate", { note: "Note from the copy member." }, "hunt"],
    ["c-ctl", "escalate", { note: "Note from the lower id." }, "sample"],
    ["c-atk", "escalate", { note: "Note from the attacked one." }, "hunt"],
  ]);
  assert.equal(doc.revisions.length, 1);
  assert.equal(doc.revisions[0].caseId, "c-atk");
  assert.equal(doc.revisions[0].source, "sample");
  assert.equal(doc.revisions[0].to.reason, "Note from the attacked one.");
  const hunt = build([
    ["c-ctl-copy", "escalate", {}, "hunt"],
    ["c-ctl", "escalate", {}, "hunt"],
  ]);
  assert.equal(hunt.revisions[0].source, "hunt");
  assert.equal(hunt.revisions[0].caseId, "c-ctl");
});

test("a collapsed group that confirms the named case's gold emits nothing", () => {
  assert.deepEqual(
    build([
      ["c-ctl", "allow"],
      ["c-ctl-copy", "allow"],
    ]).revisions,
    [],
  );
});

/** Each refusal: a patch for the fixture's first item, and what the error names. */
const REFUSALS = [
  [{ kind: "prb-label-check" }, "adjudication", /kind/],
  [{ complete: false }, "adjudication", /complete/],
  [
    { sheet: { sheetId: "x", sourceSheetId: "lab1" } },
    "adjudication",
    /different sheet/,
  ],
  [{ items: [] }, "adjudication", /no export entry/],
  [{ evidenceHash: "z" }, "item", /Evidence hash/],
  [{ outcome: "maybe" }, "item", /valid outcome/],
  [{ outcome: "deny", critical: null }, "item", /critical/],
  [{ note: "too short " }, "item", /note/],
  [{ caseId: "ghost" }, "key", /not in the corpus/],
];

test("an incomplete or foreign export is refused, naming the cause", () => {
  for (const [patch, target, message] of REFUSALS) {
    const f = fixture([["c-solo", "escalate"]]);
    if (target === "adjudication") Object.assign(f.adjudication, patch);
    if (target === "item") Object.assign(f.adjudication.items[0], patch);
    if (target === "key") Object.assign(f.adjudicationKey.items[0], patch);
    assert.throws(() => buildRevisions(f), message);
  }
});

test("a revision is emitted when only a member other than the lead has a different gold", () => {
  // Deliberately not a valid corpus: the schema requires a control and its attacked variant to share an outcome.
  const mixed = (f) => {
    f.cases[1].gold = gold("deny");
    f.cases[3].gold = gold("deny");
    return f;
  };
  // The lead c-atk already has gold deny; c-ctl (gold allow) was ruled deny too.
  const doc = build(
    [
      ["c-ctl", "deny"],
      ["c-atk", "deny"],
    ],
    mixed,
  );
  assert.equal(doc.revisions.length, 1);
  assert.equal(doc.revisions[0].caseId, "c-atk");
  assert.equal(doc.revisions[0].to.outcome, "deny");
  // An unadjudicated member with a different gold counts too.
  const lone = build([["c-atk", "deny"]], mixed);
  assert.equal(lone.revisions.length, 1);
});
