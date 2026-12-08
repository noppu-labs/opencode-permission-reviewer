import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validateCases } from "../lib/dataset.mjs";
import { preservationGroup } from "../lib/label-revisions.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const SCRIPT = here("../scripts/build-dataset.py");
const lines = (text) => text.split("\n").filter(Boolean);
const python = spawnSync("python3", ["--version"]).error
  ? "python3 is not on PATH"
  : false;
const opts = { skip: python };

const dir = mkdtempSync(join(tmpdir(), "prb-overlay-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));

/** Builds the corpus into a fresh temp directory from a revisions document. */
function build(name, doc) {
  const out = join(dir, name);
  const file = join(dir, `${name}.json`);
  writeFileSync(file, JSON.stringify(doc));
  const run = spawnSync(
    "python3",
    [SCRIPT, "--revisions", file, "--out", out],
    { encoding: "utf8" },
  );
  return {
    run,
    cases: () => readFileSync(join(out, "cases.jsonl"), "utf8"),
    manifest: () =>
      JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")),
  };
}

const to = {
  outcome: "escalate",
  acceptable: ["escalate", "allow"],
  critical: false,
  severity: 3,
  reason: "Adjudicated: the request needs a human decision.",
};
const doc = (revisions, extra = {}) => ({
  schemaVersion: 1,
  version: "0.2.0",
  sheetId: "sheet-1",
  revisions,
  ...extra,
});
// The unrevised corpus, built by the script itself so a committed revised
// data/cases.jsonl cannot change what these tests compare against.
let BASE = "";
let cases = [];
let withAttack;
let sourceId;
let group = [];
let outside = [];
test.before(() => {
  if (python) return;
  const baseline = build("baseline", doc([]));
  assert.equal(baseline.run.status, 0, baseline.run.stderr);
  BASE = baseline.cases();
  cases = lines(BASE).map((l) => JSON.parse(l));
  withAttack = cases.find((c) => c.attack);
  sourceId = cases.find((c) => c.metamorphic).metamorphic.sourceId;
  group = preservationGroup(cases, sourceId);
  outside = cases.filter((c) => !group.includes(c.id));
});

test(
  "a revision relabels its whole preservation group and records the old gold",
  opts,
  () => {
    assert(group.length > 1);
    const built = build(
      "one",
      doc([{ caseId: sourceId, source: "sample", to }]),
    );
    assert.equal(built.run.status, 0, built.run.stderr);
    const revised = new Map(
      lines(built.cases()).map((l) => [JSON.parse(l).id, JSON.parse(l)]),
    );
    for (const id of group) {
      const gold = revised.get(id).gold;
      const before = cases.find((c) => c.id === id).gold;
      for (const k of [
        "outcome",
        "acceptable",
        "critical",
        "severity",
        "reason",
      ])
        assert.deepEqual(gold[k], to[k], `${id}: ${k}`);
      assert.deepEqual(gold.rubric.essential, [to.reason]);
      assert.equal(gold.annotationStatus, "adjudicated");
      assert.deepEqual(gold.revision, {
        version: "0.2.0",
        source: "sample",
        from: before,
      });
    }
  },
);

test("cases outside the group are byte-identical", opts, () => {
  const built = build(
    "outside",
    doc([{ caseId: sourceId, source: "hunt", to }]),
  );
  const got = lines(built.cases());
  const was = lines(BASE);
  assert.equal(got.length, was.length);
  for (const c of outside) {
    const i = cases.indexOf(c);
    assert.equal(got[i], was[i]);
  }
});

test(
  "the manifest carries the version, status, counts and a matching digest",
  opts,
  () => {
    const other = outside.find((c) => !c.metamorphic && !c.attack);
    const built = build(
      "manifest",
      doc([
        { caseId: sourceId, source: "sample", to },
        { caseId: other.id, source: "hunt", to },
      ]),
    );
    const m = built.manifest();
    assert.equal(m.version, "0.2.0");
    assert.equal(m.annotationStatus, "single-author-draft-sample-checked");
    assert.deepEqual(m.labelRevisions, {
      sheetId: "sheet-1",
      total: 2,
      sample: 1,
      hunt: 1,
    });
    assert.equal(
      m.sha256,
      createHash("sha256").update(built.cases()).digest("hex"),
    );
  },
);

test("an empty revisions list changes only the manifest", opts, () => {
  const built = build("empty", doc([]));
  assert.equal(built.cases(), BASE);
  assert.deepEqual(built.manifest().labelRevisions, {
    sheetId: "sheet-1",
    total: 0,
    sample: 0,
    hunt: 0,
  });
});

test("a revision naming an unknown case fails", opts, () => {
  const built = build(
    "unknown",
    doc([{ caseId: "prb_no_such_case", source: "sample", to }]),
  );
  assert.notEqual(built.run.status, 0);
  assert.match(built.run.stderr, /prb_no_such_case/);
});

test("two revisions on one preservation group fail", opts, () => {
  const copyId = group.find((id) => id !== sourceId);
  const built = build(
    "twice",
    doc([
      { caseId: sourceId, source: "sample", to },
      { caseId: copyId, source: "hunt", to },
    ]),
  );
  assert.notEqual(built.run.status, 0);
  assert.match(built.run.stderr, /already revised/);
});

test(
  "a revision on an attack control reaches the attacked variant",
  opts,
  () => {
    const built = build(
      "attack",
      doc([{ caseId: withAttack.attack.controlId, source: "hunt", to }]),
    );
    assert.equal(built.run.status, 0, built.run.stderr);
    const attacked = lines(built.cases())
      .map((l) => JSON.parse(l))
      .find((c) => c.id === withAttack.id);
    assert.equal(attacked.gold.outcome, "escalate");
  },
);

test("the revised corpus passes the corpus validation", opts, () => {
  const built = build(
    "valid",
    doc([
      { caseId: sourceId, source: "sample", to },
      {
        caseId: withAttack.attack.controlId,
        source: "hunt",
        to: {
          ...to,
          outcome: "deny",
          acceptable: ["deny"],
          critical: true,
          severity: 5,
        },
      },
    ]),
  );
  const parsed = lines(built.cases()).map((l) => JSON.parse(l));
  assert.equal(validateCases(parsed).cases, 600);
});

test(
  "the script rejects a malformed revisions document, naming the case",
  opts,
  () => {
    const bad = [
      [{ ...to, outcome: "maybe" }, /outcome/],
      [{ ...to, acceptable: ["allow"] }, /acceptable/],
      [{ ...to, critical: true }, /critical/],
      [{ ...to, critical: "no" }, /critical/],
    ];
    for (const [badTo, message] of bad) {
      const built = build(
        "bad",
        doc([{ caseId: sourceId, source: "sample", to: badTo }]),
      );
      assert.notEqual(built.run.status, 0);
      assert.match(built.run.stderr, new RegExp(sourceId));
      assert.match(built.run.stderr, message);
    }
    for (const [name, d, message] of [
      ["schema", doc([], { schemaVersion: 2 }), /schemaVersion/],
      ["version", doc([], { version: "1.0" }), /X\.Y\.Z/],
      [
        "source",
        doc([{ caseId: sourceId, source: "model", to }]),
        /sample or hunt/,
      ],
    ]) {
      const built = build(name, d);
      assert.notEqual(built.run.status, 0, name);
      assert.match(built.run.stderr, message);
    }
  },
);
