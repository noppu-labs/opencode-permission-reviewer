import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { toJsonl } from "../lib/util.mjs";
import { fails, inScratch, succeeds } from "./cli-harness.mjs";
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
