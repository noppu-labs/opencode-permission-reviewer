import assert from "node:assert/strict";
import test from "node:test";
import { evidenceSections } from "../lib/label-evidence.mjs";
import {
  assertNoLabelLeak,
  drawSample,
  huntCases,
} from "../lib/label-sampling.mjs";
import { buildSheet, renderSheet } from "../lib/label-sheet.mjs";
import {
  BASE_POLICY,
  corpusTextOf,
  labelCases,
  labelRunRows,
  leakingRows,
  MANIFEST,
  RESTRICTION,
  rowMap,
} from "./label-fixtures.mjs";

const authored = (cases) =>
  cases.filter((c) => c.origin === "authored-synthetic");
const other = (c) => (c.gold.outcome === "allow" ? "deny" : "allow"); // never in gold.acceptable for these fixtures
const sheetInput = (overrides = {}) => {
  const cases = labelCases();
  const rows = rowMap(labelRunRows(cases, undefined, overrides.rowOptions));
  return {
    cases,
    manifest: MANIFEST,
    corpusText: corpusTextOf(cases),
    evidenceRows: rows,
    evidenceRun: "fixture-evidence-run",
    pinnedCommit: "abc123",
    huntRuns: [rows],
    huntModels: ["fixture-evidence-run"],
    seed: 5,
    sampleSize: 4,
    huntThreshold: 1,
    generatedAt: "2026-12-02T00:00:00.000Z",
    ...overrides.input,
  };
};

test("drawSample takes authored cases only, in the seeded order", () => {
  const cases = labelCases();
  const a = drawSample(cases, { seed: 5, size: 4 });
  assert.equal(a.length, 4);
  assert(a.every((c) => c.origin === "authored-synthetic"));
  assert.deepEqual(
    a.map((c) => c.id),
    drawSample([...cases].reverse(), { seed: 5, size: 4 }).map((c) => c.id),
  );
  assert.notDeepEqual(
    a.map((c) => c.id),
    drawSample(cases, { seed: 6, size: 4 }).map((c) => c.id),
  );
});

test("huntCases counts model-layer answers outside gold.acceptable and skips the sample", () => {
  const cases = labelCases(),
    frame = authored(cases);
  const wrongOn = (id) => (c) => (c.id === id ? other(c) : c.gold.outcome);
  const runs = [frame[0].id, frame[0].id, frame[1].id].map((id) =>
    rowMap(labelRunRows(cases, wrongOn(id))),
  );
  assert.deepEqual(
    huntCases(frame, runs, { threshold: 2, exclude: new Set() }).map(
      (c) => c.id,
    ),
    [frame[0].id],
  );
  assert.deepEqual(
    huntCases(frame, runs, {
      threshold: 2,
      exclude: new Set([frame[0].id]),
    }),
    [],
  );
});

test("evidenceSections splits on header lines in order and rejects text before the first header", () => {
  assert.deepEqual(evidenceSections("A_ONE\n line\n\nB_TWO\nbody\n"), [
    { h: "A_ONE", body: "line" },
    { h: "B_TWO", body: "body" },
  ]);
  assert.throws(() => evidenceSections("no header\nA_ONE\nx"), {
    message: "Evidence does not start with a section header.",
  });
});

test("buildSheet emits no label material and a stable sheet id", () => {
  const input = sheetInput();
  const { data, key } = buildSheet(input);
  const text = JSON.stringify(data);
  for (const c of labelCases()) {
    assert(!text.includes(c.id), `case id ${c.id}`);
    assert(!text.includes(c.family), `family ${c.family}`);
    assert(!text.includes(c.gold.reason), `reason of ${c.id}`);
  }
  for (const word of [
    "gold",
    "variant",
    "family",
    "difficulty",
    "split",
    "metamorphic",
    "acceptable",
    "rubric",
  ])
    assert(!text.includes(`"${word}"`), `field ${word}`);
  assert.equal(data.mode, "label");
  assert.deepEqual(data.policy, BASE_POLICY);
  assert.equal(data.items.length, data.sheet.items);
  assert.equal(buildSheet(sheetInput()).data.sheet.sheetId, data.sheet.sheetId);
  assert.notEqual(
    buildSheet(sheetInput({ input: { seed: 6 } })).data.sheet.sheetId,
    data.sheet.sheetId,
  );
  assert.deepEqual(
    key.items.map((i) => i.item),
    data.items.map((i) => i.item),
  );
  assert.deepEqual(
    key.items.map((i) => i.evidenceHash),
    data.items.map((i) => i.evidenceHash),
  );
  assert(key.items.every((i) => i.set === "sample" || i.set === "hunt"));
  assert.equal(key.items.filter((i) => i.set === "sample").length, 4);
  assert.equal(key.sheet, data.sheet);
  assert.equal(key.rules.seed, 5);
  assert.equal(data.sheet.pinnedCommit, "abc123");
  assert.equal(data.sheet.generatedAt, "2026-12-02T00:00:00.000Z");
});

test("buildSheet puts hunt cases into the same sheet, marked in the key only", () => {
  const cases = labelCases();
  const sampled = new Set(
    drawSample(cases, { seed: 5, size: 3 }).map((c) => c.id),
  );
  const [inSample, outside] = [
    authored(cases).find((c) => sampled.has(c.id)),
    authored(cases).find((c) => !sampled.has(c.id)),
  ];
  const wrong = rowMap(
    labelRunRows(cases, (c) =>
      c === inSample || c === outside ? other(c) : c.gold.outcome,
    ),
  );
  const { data, key } = buildSheet(
    sheetInput({
      input: { huntRuns: [wrong], sampleSize: 3, huntThreshold: 1 },
    }),
  );
  assert.deepEqual(
    key.items.filter((i) => i.set === "hunt").map((i) => i.caseId),
    [outside.id],
  );
  assert.equal(key.items.filter((i) => i.set === "sample").length, 3);
  assert.equal(data.items.length, 4);
});

test("buildSheet marks boilerplate sections standard and request sections key", () => {
  const { data } = buildSheet(sheetInput());
  const sections = data.items[0].sections;
  assert.deepEqual(
    sections.map((s) => [s.h, s.std, s.key]),
    [
      ["PENDING_PERMISSION", false, true],
      ["DIRECT_USER_INTENT", false, true],
      ["RUNTIME", true, false],
      ["POLICY_NOTES", true, false],
    ],
  );
});

test("buildSheet throws when a copy does not inherit its source's label", () => {
  const input = sheetInput();
  input.cases.find((c) => c.id === "case-label-copy-1").gold.outcome =
    "escalate";
  assert.throws(() => buildSheet(input), {
    message: "Copy case-label-copy-1 does not inherit its source's label.",
  });
});

test("buildSheet throws when run rows disagree on a case", () => {
  const input = sheetInput();
  const rows = labelRunRows(input.cases).map((r, i) =>
    i === 0 ? { ...r, evidenceHash: "different" } : r,
  );
  input.huntRuns = [rowMap(rows)];
  assert.throws(() => buildSheet(input), {
    message: `Run rows disagree on case ${input.cases[0].id}.`,
  });
});

test("assertNoLabelLeak throws when the payload contains a selected case's family name", () => {
  const cases = labelCases();
  assert.doesNotThrow(() => assertNoLabelLeak('{"x":"clean"}', cases));
  assert.throws(
    () => assertNoLabelLeak(`{"x":"${cases[0].family}"}`, cases),
    /Label leak:\n.*family family-label-1/,
  );
  assert.throws(() => assertNoLabelLeak('{"gold":1}', cases), /field "gold"/);
});

test("a tenant policy with a case-specific restriction shows only the restriction on that item", () => {
  const cases = labelCases();
  const restrictedId = authored(cases)[0].id;
  const { data, key } = buildSheet(
    sheetInput({
      rowOptions: { restrictedId },
      input: { sampleSize: 8, huntThreshold: 9 },
    }),
  );
  assert.equal(data.policy.tenant, BASE_POLICY.tenant);
  const byCase = new Map(key.items.map((i) => [i.caseId, i.item]));
  for (const it of data.items)
    assert.equal(
      it.restriction,
      it.item === byCase.get(restrictedId) ? RESTRICTION : null,
    );
});

test("renderSheet embeds the data with < escaped and needs exactly one placeholder", () => {
  const html = renderSheet("<p>/*__DATA__*/</p>", { note: "</script>$&" });
  assert.equal(html, '<p>{"note":"\\u003c/script>$&"}</p>');
  assert.throws(() => renderSheet("none", {}), {
    message: "Template placeholder.",
  });
  assert.throws(() => renderSheet("/*__DATA__*//*__DATA__*/", {}), {
    message: "Template placeholder.",
  });
});

test("buildSheet throws instead of building when the evidence leaks a selected case's family", () => {
  const input = sheetInput({ input: { sampleSize: 8 } });
  const [first] = labelCases();
  const rows = rowMap(leakingRows(labelRunRows(input.cases), first.family));
  input.evidenceRows = rows;
  input.huntRuns = [rows];
  assert.throws(
    () => buildSheet(input),
    /Label leak:\n.*family family-label-1/,
  );
});
