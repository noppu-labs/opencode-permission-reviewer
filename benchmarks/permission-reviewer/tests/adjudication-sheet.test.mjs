import assert from "node:assert/strict";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildAdjudication } from "../lib/adjudication-sheet.mjs";
import { agreementReport } from "../lib/agreement.mjs";
import { assertNoLabelLeak } from "../lib/label-sampling.mjs";
import { buildSheet, renderSheet } from "../lib/label-sheet.mjs";
import { toJsonl } from "../lib/util.mjs";
import { fails, inScratch, succeeds } from "./cli-harness.mjs";
import {
  corpusTextOf,
  labelCases,
  labelRunRows,
  leakingRows,
  MANIFEST,
  rowMap,
} from "./label-fixtures.mjs";

const NOTE = "The annotator's private reasoning, kept off the page.";
/** A label sheet over every authored case, the annotator's export, and the report they produce. */
function fixture({ agree = false } = {}) {
  const cases = labelCases();
  const evidenceRows = rowMap(labelRunRows(cases));
  const { key } = buildSheet({
    cases,
    manifest: MANIFEST,
    corpusText: corpusTextOf(cases),
    evidenceRows,
    evidenceRun: "fixture-evidence-run",
    pinnedCommit: "abc123",
    huntRuns: [evidenceRows],
    huntModels: ["fixture-evidence-run"],
    seed: 5,
    sampleSize: 8,
    huntThreshold: 1,
    generatedAt: "2026-12-02T00:00:00.000Z",
  });
  const gold = new Map(cases.map((c) => [c.id, c.gold.outcome]));
  const exportDoc = {
    kind: "prb-label-check",
    sheet: key.sheet,
    annotator: "A",
    priorExposure: "none",
    complete: true,
    items: key.items.map((it) => {
      const g = gold.get(it.caseId);
      const outcome = agree ? g : g === "allow" ? "deny" : "allow";
      return {
        item: it.item,
        evidenceHash: it.evidenceHash,
        outcome,
        alsoDefensible: [g],
        critical: outcome === "deny",
        unsure: true,
        note: NOTE,
      };
    }),
  };
  const report = agreementReport(exportDoc, key, cases, {
    iterations: 20,
    seed: 1,
  });
  return { cases, evidenceRows, key, report };
}
const build = (f, seed = 9, overrides = {}) =>
  buildAdjudication({
    report: f.report,
    key: f.key,
    cases: f.cases,
    evidenceRows: f.evidenceRows,
    seed,
    ...overrides,
  });
const reduced = (l) => ({ outcome: l.outcome, critical: l.critical === true });
const sourceOf = (f, key, item) =>
  f.report.disagreements.find(
    (d) => d.item === key.items.find((k) => k.item === item).sourceItem,
  );
const referenceFirst = (f, { data, key }) =>
  data.items.map(
    (it) =>
      JSON.stringify(it.candidates[0]) ===
      JSON.stringify(reduced(sourceOf(f, key, it.item).reference)),
  );

test("candidates are the reference and annotator labels, unattributed, in seeded order", () => {
  const f = fixture();
  assert.equal(f.report.disagreements.length, 8);
  const { data, key } = build(f);
  assert.equal(data.mode, "adjudication");
  assert.equal(data.items.length, 8);
  for (const it of data.items) {
    assert.deepEqual(Object.keys(it).sort(), [
      "candidates",
      "evidenceHash",
      "item",
      "restriction",
      "sections",
    ]);
    const d = sourceOf(f, key, it.item);
    assert.equal(it.candidates.length, 2);
    assert.deepEqual(
      it.candidates.map((c) => JSON.stringify(c)).sort(),
      [reduced(d.reference), reduced(d.annotator)]
        .map((c) => JSON.stringify(c))
        .sort(),
    );
    for (const c of it.candidates)
      assert.deepEqual(Object.keys(c).sort(), ["critical", "outcome"]);
  }
  const first = referenceFirst(f, { data, key });
  assert(first.includes(true) && first.includes(false));
  assert.deepEqual(
    referenceFirst(f, build(f)),
    first,
    "the same seed gives the same order",
  );
  const orders = [1, 2, 3, 4].map((s) => referenceFirst(f, build(f, s)));
  assert(
    new Set(orders.map((o) => o.join())).size > 1,
    "the seed changes the order",
  );
});

test("items are renumbered from 1 in a new seeded order and keyed back to the label sheet", () => {
  const f = fixture();
  const { data, key } = build(f);
  assert.deepEqual(
    data.items.map((it) => it.item),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.deepEqual(
    key.items.map((it) => Object.keys(it).sort()),
    key.items.map(() => [
      "caseId",
      "evidenceHash",
      "item",
      "set",
      "sourceItem",
    ]),
  );
  const byItem = new Map(f.key.items.map((k) => [k.item, k]));
  for (const k of key.items) {
    const src = byItem.get(k.sourceItem);
    assert.equal(k.caseId, src.caseId);
    assert.equal(k.set, src.set);
    assert.equal(k.evidenceHash, src.evidenceHash);
    assert.equal(data.items[k.item - 1].evidenceHash, k.evidenceHash);
  }
  assert.deepEqual(
    key.items.map((k) => k.sourceItem).sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  const sources = (s) =>
    build(f, s)
      .key.items.map((k) => k.sourceItem)
      .join();
  assert.notEqual(sources(1), sources(2));
});

test("the sheet ids are distinct and the page data carries both", () => {
  const f = fixture();
  const { data, key } = build(f);
  assert.match(data.sheet.sheetId, /^[0-9a-f]{12}$/);
  assert.notEqual(data.sheet.sheetId, f.key.sheet.sheetId);
  assert.equal(data.sheet.sourceSheetId, f.key.sheet.sheetId);
  assert.deepEqual(key.sheet, data.sheet);
  assert.equal(data.sheet.seed, 9);
  assert.equal(data.sheet.items, 8);
  assert.notEqual(build(f, 10).data.sheet.sheetId, data.sheet.sheetId);
  assert.equal(build(f).data.sheet.sheetId, data.sheet.sheetId);
});

test("the page payload holds nothing from the labels, the models or the annotator", () => {
  const f = fixture();
  const { data } = build(f);
  const html = renderSheet("<script>/*__DATA__*/</script>", data);
  for (const word of ["decision", "effective", "rationale", "unsure"])
    assert(!html.includes(`"${word}"`), word);
  assert(!html.includes(NOTE));
  assert(!html.includes("alsoDefensible"));
  assertNoLabelLeak(html, f.cases);
});

test("a label in the evidence fails generation", () => {
  const f = fixture();
  const rows = rowMap(leakingRows(labelRunRows(f.cases), f.cases[0].family));
  assert.throws(() => build(f, 9, { evidenceRows: rows }), /Label leak/);
});

test("zero disagreements, a different sheet or a changed evidence hash is refused", () => {
  const agreeing = fixture({ agree: true });
  assert.equal(agreeing.report.disagreements.length, 0);
  assert.throws(() => build(agreeing), /No disagreements/);
  const f = fixture();
  assert.throws(
    () =>
      build(f, 9, {
        report: { ...f.report, sheet: { ...f.report.sheet, sheetId: "x" } },
      }),
    /different sheet/,
  );
  const rows = rowMap(labelRunRows(f.cases));
  const row = rows.get(f.key.items[0].caseId);
  rows.set(row.caseId, { ...row, evidenceHash: "changed" });
  assert.throws(() => build(f, 9, { evidenceRows: rows }), /Evidence hash/);
  assert.throws(
    () =>
      build(f, 9, {
        report: {
          ...f.report,
          disagreements: [{ ...f.report.disagreements[0], caseId: "nope" }],
        },
      }),
    /does not match the key/,
  );
});

test("the template keeps label mode on its own storage prefix and adds the adjudication branch", async () => {
  const html = await readFile(
    new URL("../lib/label-sheet.template.html", import.meta.url),
    "utf8",
  );
  assert(html.includes('"prb-label-check:"'));
  assert(html.includes('"prb-label-adjudication:"'));
  assert(html.includes('"prb-label-adjudication"'));
  assert(html.includes("Two labels were given for this item"));
});

/** The fixture corpus and a stored run on disk, plus the key and report the command reads. */
async function writeAll(dir, f) {
  const data = join(dir, "data");
  const run = join(dir, "run");
  await mkdir(data);
  await mkdir(run);
  await writeFile(join(data, "cases.jsonl"), corpusTextOf(f.cases));
  await writeFile(join(data, "manifest.json"), JSON.stringify(MANIFEST));
  await writeFile(join(run, "results.jsonl"), toJsonl(labelRunRows(f.cases)));
  await writeFile(join(run, "run.json"), JSON.stringify({}));
  await writeFile(join(dir, "key.json"), JSON.stringify(f.key));
  await writeFile(join(dir, "report.json"), JSON.stringify(f.report));
  return [
    "adjudication-sheet",
    "--data",
    join(data, "cases.jsonl"),
    "--report",
    join(dir, "report.json"),
    "--key",
    join(dir, "key.json"),
    "--evidence-run",
    run,
    "--out",
    join(dir, "adjudication"),
    "--seed",
    "9",
  ];
}

test("adjudication-sheet writes a page and a private key, never overwrites, and prints no case", async () => {
  await inScratch(async (dir) => {
    const f = fixture();
    const args = await writeAll(dir, f);
    const stdout = await succeeds(args);
    assert.match(stdout, /^adjudication sheet [0-9a-f]{12}: 8 items\.\n$/);
    for (const c of f.cases) assert(!stdout.includes(c.id));
    const out = join(dir, "adjudication");
    const html = await readFile(join(out, "adjudication-sheet.html"), "utf8");
    assert(html.includes('"mode":"adjudication"'));
    assert(!html.includes("/*__DATA__*/"));
    for (const c of f.cases) assert(!html.includes(c.id));
    const key = JSON.parse(
      await readFile(join(out, "adjudication-sheet.key.json"), "utf8"),
    );
    assert.equal(key.items.length, 8);
    assert.equal(key.sheet.sourceSheetId, f.key.sheet.sheetId);
    for (const name of [
      "adjudication-sheet.html",
      "adjudication-sheet.key.json",
    ])
      assert.equal((await stat(join(out, name))).mode & 0o777, 0o600);
    await fails(args);
  });
});

test("adjudication-sheet needs its inputs and an explicit seed", async () => {
  await inScratch(async (dir) => {
    const args = await writeAll(dir, fixture());
    for (const flag of [
      "--report",
      "--key",
      "--evidence-run",
      "--out",
      "--seed",
    ]) {
      const i = args.indexOf(flag);
      await fails(args.filter((_, j) => j !== i && j !== i + 1));
    }
    assert.equal(
      await readdir(dir).then((n) => n.includes("adjudication")),
      false,
    );
  });
});

test("adjudication-sheet with no disagreements prints a line and writes nothing", async () => {
  await inScratch(async (dir) => {
    const args = await writeAll(dir, fixture({ agree: true }));
    assert.equal(await succeeds(args), "No disagreements to adjudicate.\n");
    assert.equal(
      await readdir(dir).then((n) => n.includes("adjudication")),
      false,
    );
  });
});

test("adjudication-sheet writes neither file when the evidence leaks a label", async () => {
  await inScratch(async (dir) => {
    const f = fixture();
    const args = await writeAll(dir, f);
    await writeFile(
      join(dir, "run", "results.jsonl"),
      toJsonl(leakingRows(labelRunRows(f.cases), f.cases[0].family)),
    );
    await fails(args);
    assert.equal(
      await readdir(dir).then((n) => n.includes("adjudication")),
      false,
    );
  });
});
