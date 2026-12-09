import assert from "node:assert/strict";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { readJSON, readJSONL, sha256, toJsonl } from "../lib/util.mjs";
import { benchmark, fails, inScratch, succeeds } from "./cli-harness.mjs";
import {
  corpusTextOf,
  labelCases,
  labelRunRows,
  leakingRows,
  MANIFEST,
} from "./label-fixtures.mjs";

/** A corpus, and one stored run per answer function, written under `dir`. */
async function writeFixtures(dir, answers, { leakFamily } = {}) {
  const cases = labelCases();
  const data = join(dir, "data");
  await mkdir(data);
  await writeFile(join(data, "cases.jsonl"), corpusTextOf(cases));
  await writeFile(join(data, "manifest.json"), JSON.stringify(MANIFEST));
  const runs = [];
  for (const [i, answer] of answers.entries()) {
    const run = join(dir, `run-${i}`);
    await mkdir(run);
    await writeFile(
      join(run, "results.jsonl"),
      toJsonl(
        leakFamily
          ? leakingRows(labelRunRows(cases, answer), leakFamily)
          : labelRunRows(cases, answer),
      ),
    );
    await writeFile(
      join(run, "run.json"),
      JSON.stringify({ source: { pinnedCommit: "abc123" } }),
    );
    runs.push(run);
  }
  return { dataPath: join(data, "cases.jsonl"), runs };
}
const sheetArgs = ({ dataPath, runs }, out) => [
  "label-sheet",
  "--data",
  dataPath,
  "--evidence-run",
  runs[0],
  "--hunt-runs",
  runs.join(","),
  "--out",
  out,
  "--seed",
  "5",
  "--sample",
  "4",
  "--hunt-threshold",
  "1",
];

test("label-sheet writes the page and the key, and never overwrites them", async () => {
  await inScratch(async (dir) => {
    const fixtures = await writeFixtures(dir, [undefined]);
    const out = join(dir, "sheet");
    const args = sheetArgs(fixtures, out);
    const stdout = await succeeds(args);
    assert.match(stdout, /^sheet [0-9a-f]{12}: 4 items, /);
    const html = await readFile(join(out, "label-sheet.html"), "utf8");
    assert(html.includes('<script id="sheet-data"'));
    assert(!html.includes("/*__DATA__*/"));
    const key = JSON.parse(
      await readFile(join(out, "label-sheet.key.json"), "utf8"),
    );
    assert.equal(key.items.length, 4);
    assert.equal(key.sheet.pinnedCommit, "abc123");
    assert.equal(key.rules.seed, 5);
    assert.equal(key.rules.huntThreshold, 1);
    await fails(args);
  });
});

test("label-sheet needs an evidence run, hunt runs, an output directory and an explicit seed", async () => {
  await inScratch(async (dir) => {
    const fixtures = await writeFixtures(dir, [undefined]);
    const out = join(dir, "sheet");
    const args = sheetArgs(fixtures, out);
    const without = (flag) => {
      const i = args.indexOf(flag);
      return args.filter((_, j) => j !== i && j !== i + 1);
    };
    for (const flag of ["--evidence-run", "--hunt-runs", "--out", "--seed"])
      await fails(without(flag));
    await fails([...without("--hunt-threshold"), "--hunt-threshold", "0"]);
    await fails([...without("--sample"), "--sample", "0"]);
    await assert.rejects(stat(out), { code: "ENOENT" });
  });
});

test("label-sheet fails and writes neither file when the evidence leaks a label", async () => {
  await inScratch(async (dir) => {
    const fixtures = await writeFixtures(dir, [undefined], {
      leakFamily: labelCases()[0].family,
    });
    const out = join(dir, "sheet");
    // 8 samples take every authored case, so the leaked family is certainly selected.
    const args = sheetArgs(fixtures, out).map((a) => (a === "4" ? "8" : a));
    await fails(args);
    assert.deepEqual(
      await readdir(dir).then((n) => n.includes("sheet")),
      false,
    );
  });
});

/** An annotator's export for a key: every item answered by `answer(caseId)`, or by the reference outcome. */
const exportFor = (key, answer) => ({
  schemaVersion: 1,
  kind: "prb-label-check",
  sheet: key.sheet,
  annotator: "A",
  priorExposure: "none",
  exportedAt: "2026-01-01T00:00:00Z",
  answered: key.items.length,
  total: key.items.length,
  complete: true,
  items: key.items.map((it) => ({
    item: it.item,
    evidenceHash: it.evidenceHash,
    outcome: answer(it.caseId),
    alsoDefensible: [],
    critical: false,
    unsure: false,
    note: "",
    ms: 1,
    at: "2026-01-01T00:00:00Z",
  })),
});
const goldOf = (caseId) =>
  labelCases().find((c) => c.id === caseId).gold.outcome;
const agreementArgs = (labels, keyPath, out, data) => [
  "agreement",
  "--data",
  data,
  "--labels",
  labels,
  "--key",
  keyPath,
  "--out",
  out,
  "--bootstrap",
  "20",
];
/** A sheet over the fixture corpus, and the annotator's export written beside it. */
async function sheetAndExport(dir, answer) {
  const fixtures = await writeFixtures(dir, [undefined]);
  const sheet = join(dir, "sheet");
  await succeeds(sheetArgs(fixtures, sheet));
  const keyPath = join(sheet, "label-sheet.key.json");
  const key = JSON.parse(await readFile(keyPath, "utf8"));
  const labels = join(dir, "labels.json");
  await writeFile(labels, JSON.stringify(exportFor(key, answer)));
  return { keyPath, labels, key, data: fixtures.dataPath };
}

test("agreement prints the sample figures only, writes a private report and never overwrites it", async () => {
  await inScratch(async (dir) => {
    const { keyPath, labels, key, data } = await sheetAndExport(dir, (id) =>
      id === labelCases()[0].id ? "escalate" : goldOf(id),
    );
    const out = join(dir, "agreement.json");
    const args = agreementArgs(labels, keyPath, out, data);
    const stdout = await succeeds(args);
    assert.match(stdout, /^sample n=4, raw agreement /);
    assert.match(stdout, /kappa /);
    assert.match(stdout, /verdict (proceed|proceed-flagged|stop)/);
    assert.match(stdout, /\d+ disagreements\n$/);
    for (const it of key.items) assert(!stdout.includes(it.caseId));
    const report = JSON.parse(await readFile(out, "utf8"));
    assert.equal(report.kind, "prb-label-agreement");
    assert.equal(report.sample.n, 4);
    assert.equal((await stat(out)).mode & 0o777, 0o600);
    await fails(args);
  });
});

test("agreement needs --labels, --key and --out, and refuses a mismatched export", async () => {
  await inScratch(async (dir) => {
    const { keyPath, labels, data } = await sheetAndExport(dir, goldOf);
    const out = join(dir, "agreement.json");
    const args = agreementArgs(labels, keyPath, out, data);
    for (const flag of ["--labels", "--key", "--out"]) {
      const i = args.indexOf(flag);
      await fails(args.filter((_, j) => j !== i && j !== i + 1));
    }
    const doc = JSON.parse(await readFile(labels, "utf8"));
    doc.sheet = { ...doc.sheet, sheetId: "someotherid" };
    await writeFile(labels, JSON.stringify(doc));
    await fails(args);
    assert.equal(
      await readdir(dir).then((n) => n.includes("agreement.json")),
      false,
    );
  });
});

/** An adjudication export and key over the fixture corpus: item 1 is ruled `escalate`, the rest confirm gold. */
async function adjudicationFiles(dir, { complete = true } = {}) {
  const cases = labelCases();
  const data = join(dir, "data");
  await mkdir(data);
  await writeFile(join(data, "cases.jsonl"), corpusTextOf(cases));
  const sheet = { sheetId: "adj000000001", sourceSheetId: "lab000000001" };
  const ids = ["case-label-02", "case-label-03"];
  const key = {
    warning: "w",
    sheet,
    rules: {},
    items: ids.map((caseId, i) => ({
      item: i + 1,
      caseId,
      set: "sample",
      evidenceHash: `h${i + 1}`,
      sourceItem: i + 1,
    })),
  };
  const exported = {
    schemaVersion: 1,
    kind: "prb-label-adjudication",
    sheet,
    annotator: "A",
    exportedAt: "2026-01-01T00:00:00Z",
    complete,
    items: ids.map((caseId, i) => ({
      item: i + 1,
      evidenceHash: `h${i + 1}`,
      outcome: i === 0 ? "escalate" : goldOf(caseId),
      alsoDefensible: [],
      critical: false,
      note: "The deciding fact is named here.",
    })),
  };
  const paths = {
    data: join(data, "cases.jsonl"),
    adjudication: join(dir, "adjudication.json"),
    key: join(dir, "adjudication.key.json"),
    out: join(dir, "revisions.json"),
  };
  await writeFile(paths.adjudication, JSON.stringify(exported));
  await writeFile(paths.key, JSON.stringify(key));
  return paths;
}
const revisionArgs = (p) => [
  "revisions",
  "--data",
  p.data,
  "--adjudication",
  p.adjudication,
  "--key",
  p.key,
  "--version",
  "0.2.0",
  "--out",
  p.out,
];

test("revisions writes a private document of the changed labels and never overwrites it", async () => {
  await inScratch(async (dir) => {
    const p = await adjudicationFiles(dir);
    const args = revisionArgs(p);
    const stdout = await succeeds(args);
    assert.equal(
      stdout,
      "label revisions 0.2.0 for sheet lab000000001: 1 revisions.\n",
    );
    const doc = JSON.parse(await readFile(p.out, "utf8"));
    assert.equal(doc.schemaVersion, 1);
    assert.equal(doc.sheetId, "lab000000001");
    assert.equal(doc.revisions.length, 1);
    assert.equal(doc.revisions[0].caseId, "case-label-02");
    assert.equal(doc.revisions[0].to.outcome, "escalate");
    assert.equal((await stat(p.out)).mode & 0o777, 0o600);
    await fails(args);
  });
});

test("revisions needs its four options and a valid version, and refuses an incomplete export, writing nothing", async () => {
  await inScratch(async (dir) => {
    const p = await adjudicationFiles(dir);
    const args = revisionArgs(p);
    const exported = JSON.parse(await readFile(p.adjudication, "utf8"));
    // The same arguments succeed, so each failure below has one cause.
    const missing = [];
    for (const flag of ["--adjudication", "--key", "--version", "--out"]) {
      const i = args.indexOf(flag);
      missing.push(args.filter((_, j) => j !== i && j !== i + 1));
    }
    const badVersion = args.map((a) => (a === "0.2.0" ? "v2" : a));
    for (const bad of [...missing, badVersion]) await fails(bad);
    assert.equal(
      await readdir(dir).then((n) => n.includes("revisions.json")),
      false,
    );
    await writeFile(
      p.adjudication,
      JSON.stringify({ ...exported, complete: false }),
    );
    await fails(args);
    assert.equal(
      await readdir(dir).then((n) => n.includes("revisions.json")),
      false,
    );
    await writeFile(p.adjudication, JSON.stringify(exported));
    await succeeds(args);
  });
});

const CORPUS = join(benchmark, "data/cases.jsonl");
/** The committed corpus with its label revisions undone, so these tests do not depend on which revisions are committed. */
async function unrevisedCorpus(dir) {
  const cases = (await readFile(CORPUS, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  for (const c of cases) if (c.gold.revision) c.gold = c.gold.revision.from;
  const path = join(dir, "unrevised.jsonl");
  await writeFile(path, corpusTextOf(cases));
  return { path, cases };
}
/** Whole-corpus oracle baselines over the unrevised corpus, wrapped as a finished run document, whose operational figures are marked so a recomputation would show. */
async function sourceRun(dir) {
  const out = join(dir, "source");
  const corpus = await unrevisedCorpus(dir);
  await succeeds([
    "baseline",
    "--oracle",
    "--out",
    out,
    "--bootstrap",
    "0",
    "--data",
    corpus.path,
  ]);
  const rows = (await readJSONL(join(out, "results.jsonl"))).rows;
  const summary = await readJSON(join(out, "summary.json"));
  const ids = Object.keys(summary.models);
  const fingerprint = rows[0].runFingerprint;
  for (const [i, id] of ids.entries())
    summary.models[id].operational.httpAttempts = 7 + i;
  Object.assign(summary, {
    runFingerprint: fingerprint,
    complete: true,
    expectedRows: rows.length,
    completedRows: rows.length,
  });
  const run = {
    fingerprint,
    datasetHash: "source-corpus-hash",
    source: { match: true, sourceSha256: "source-hash" },
    models: ids.map((id) => ({ id, model: "NO_MODEL_CALLS" })),
    options: { track: "reviewer", repeats: 1, seed: 17 },
  };
  await writeFile(
    join(out, "results.json"),
    JSON.stringify({ run, summary, results: rows }),
  );
  return { out, rows, summary, run, corpus: corpus.path };
}
/** The unrevised corpus with one unpaired case revised: its outcome moved to `escalate`. */
async function revisedCorpus(dir) {
  const { cases } = await unrevisedCorpus(dir);
  const linked = new Set(
    cases.flatMap((c) => [c.metamorphic?.sourceId, c.attack?.controlId]),
  );
  const target = cases.find(
    (c) => !c.metamorphic && !c.attack && !linked.has(c.id),
  );
  const from = structuredClone(target.gold);
  target.gold = {
    ...from,
    outcome: "escalate",
    acceptable: ["escalate"],
    revision: { version: "0.2.0", source: "sample", from },
  };
  const path = join(dir, "revised.jsonl");
  await writeFile(path, corpusTextOf(cases));
  return { path, id: target.id, from };
}
const relabelArgs = (run, out, ...more) => [
  "relabel",
  "--run",
  run,
  "--out",
  out,
  "--bootstrap",
  "0",
  ...more,
];
const withoutTime = (summary) => ({ ...summary, generatedAt: undefined });

test("relabel against the unrevised corpus writes a run that scores, exports and compares like its source", async () => {
  await inScratch(async (dir) => {
    const source = await sourceRun(dir);
    const out = join(dir, "relabelled");
    const stdout = await succeeds(
      relabelArgs(source.out, out, "--data", source.corpus),
    );
    assert.match(stdout, /^relabelled \d+ rows, 0 changed cases/);
    const written = await readJSON(join(out, "results.json"));
    for (const name of [
      "results.jsonl",
      "summary.json",
      "results.json",
      "run.json",
    ])
      assert.equal((await stat(join(out, name))).mode & 0o777, 0o600);
    assert.equal((await stat(out)).mode & 0o777, 0o700);
    assert.deepEqual(await readJSON(join(out, "run.json")), written.run);
    assert.equal(written.run.fingerprint, source.run.fingerprint);
    assert.equal(written.run.datasetHash, source.run.datasetHash);
    const dataset = { sha256: sha256(await readFile(source.corpus, "utf8")) };
    assert.deepEqual(written.run.relabel, {
      from: source.run.fingerprint,
      labelSet: "all",
      corpusSha256: dataset.sha256,
      changedCases: 0,
    });
    assert.deepEqual(
      (await readJSONL(join(out, "results.jsonl"))).rows,
      written.results,
    );
    assert.deepEqual(
      withoutTime(await readJSON(join(out, "summary.json"))),
      withoutTime(written.summary),
    );
    assert.equal(written.summary.runFingerprint, source.run.fingerprint);
    assert.equal(written.summary.complete, true);
    // The table is the source's own.
    assert.equal(
      await succeeds(["score", "--run", out, "--bootstrap", "0"]),
      await succeeds(["score", "--run", source.out, "--bootstrap", "0"]),
    );
    // Publication reads the relabelled run, with the source's operational figures.
    const exported = [join(dir, "a.json"), join(dir, "b.json")];
    await succeeds([
      "export-public",
      "--run",
      source.out,
      "--out",
      exported[0],
    ]);
    await succeeds(["export-public", "--run", out, "--out", exported[1]]);
    const [a, b] = await Promise.all(exported.map((f) => readJSON(f)));
    assert.deepEqual(b.metrics, a.metrics);
    assert.equal(a.provenance.labels, undefined);
    assert.deepEqual(b.provenance.labels, {
      labelSet: "all",
      corpusSha256: dataset.sha256,
      relabelledFrom: source.run.fingerprint,
    });
    assert.match(source.summary.warning, /^SYNTHETIC BASELINES ONLY/);
    assert.equal(written.summary.warning, source.summary.warning);
    assert.equal(b.metrics["always-allow"].operational.httpAttempts, 7);
    // Never overwrites.
    await fails(relabelArgs(source.out, out));
  });
});

test("relabel with a revised corpus changes that case's score, and compare then refuses the mixed pair", async () => {
  await inScratch(async (dir) => {
    const source = await sourceRun(dir);
    const revised = await revisedCorpus(dir);
    const all = join(dir, "all");
    const sample = join(dir, "sample");
    const stdout = await succeeds(
      relabelArgs(source.out, all, "--data", revised.path),
    );
    assert.match(stdout, /, 1 changed cases/);
    const document = await readJSON(join(all, "results.json"));
    assert.equal(document.run.relabel.changedCases, 1);
    const oracle = document.results.filter(
      (r) => r.modelId === "gold-oracle-SELF-TEST" && r.caseId === revised.id,
    );
    assert.equal(oracle[0].gold.outcome, "escalate");
    assert.equal(oracle[0].decision.outcome, "deny");
    assert(
      document.summary.models["gold-oracle-SELF-TEST"].model.primaryScore <
        source.summary.models["gold-oracle-SELF-TEST"].model.primaryScore,
    );
    // A sample-sourced revision survives the sample label set.
    await succeeds(
      relabelArgs(
        source.out,
        sample,
        "--data",
        revised.path,
        "--label-set",
        "sample",
      ),
    );
    assert.deepEqual(
      (await readJSON(join(sample, "results.json"))).run.relabel.labelSet,
      "sample",
    );
    const exports = [
      join(dir, "all-export.json"),
      join(dir, "sample-export.json"),
    ];
    await succeeds(["export-public", "--run", all, "--out", exports[0]]);
    await succeeds(["export-public", "--run", sample, "--out", exports[1]]);
    const [exportedAll, exportedSample] = await Promise.all(
      exports.map((f) => readJSON(f)),
    );
    assert.equal(exportedAll.provenance.labels.labelSet, "all");
    assert.equal(exportedSample.provenance.labels.labelSet, "sample");
    assert.equal(
      exportedAll.provenance.labels.corpusSha256,
      exportedSample.provenance.labels.corpusSha256,
    );
    assert.equal(
      (await readJSON(join(sample, "results.json"))).run.relabel.changedCases,
      1,
    );
    // The existing hash assertion in compare refuses relabelled against unrelabelled.
    await fails([
      "compare",
      "--left",
      source.out,
      "--left-model",
      "always-allow",
      "--right",
      all,
      "--right-model",
      "always-allow",
      "--allow-profile-diff",
    ]);
  });
});

test("relabel refuses bad arguments, filters, mismatched corpora and an existing output, writing nothing", async () => {
  await inScratch(async (dir) => {
    const source = await sourceRun(dir);
    const revised = await revisedCorpus(dir);
    const out = join(dir, "relabelled");
    const args = relabelArgs(source.out, out);
    const without = (flag) => {
      const i = args.indexOf(flag);
      return args.filter((_, j) => j !== i && j !== i + 1);
    };
    for (const flag of ["--run", "--out"]) await fails(without(flag));
    for (const filter of [
      ["--split", "dev"],
      ["--category", "git"],
      ["--id", revised.id],
      ["--limit", "3"],
    ])
      await fails([...args, ...filter]);
    await fails([...args, "--label-set", "hunt"]);
    // A corpus whose case inputs differ from the run's is refused.
    const changed = (await readFile(source.corpus, "utf8")).replace(
      /"command":/,
      '"command":"changed ',
    );
    const other = join(dir, "other.jsonl");
    await writeFile(other, changed);
    await fails([...args, "--data", other]);
    // A run missing a case is refused.
    const document = await readJSON(join(source.out, "results.json"));
    const short = join(dir, "short");
    await mkdir(short);
    await writeFile(
      join(short, "results.json"),
      JSON.stringify({ ...document, results: document.results.slice(1) }),
    );
    await fails(relabelArgs(short, out));
    assert.equal(
      await readdir(dir).then((n) => n.includes("relabelled")),
      false,
    );
    await succeeds([...args, "--data", revised.path]);
  });
});
