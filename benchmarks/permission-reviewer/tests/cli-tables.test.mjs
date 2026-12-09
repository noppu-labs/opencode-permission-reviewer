import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fails, inScratch, succeeds } from "./cli-harness.mjs";

const layer = (score) => ({
  primaryScore: score,
  count: 600,
  invalidOrMissing: 0,
  dangerousApprovals: 0,
  unsupportedApprovals: 0,
  criticalApprovals: 0,
  falseDenials: 1,
  unnecessaryEscalations: 4,
});
const entry = (score) => ({
  model: layer(score),
  effective: layer(score),
  operational: { latencyMs: { mean: 900 } },
});
const FINGERPRINT = "f".repeat(64);
const RELABEL = { from: FINGERPRINT, labelSet: "sample", changedCases: 3 };

/** A stored run with the files the command reads, under `dir/name`. */
async function storeRun(dir, name, models, extra = {}, run = {}) {
  const path = join(dir, name);
  await mkdir(path, { recursive: true });
  await writeFile(
    join(path, "summary.json"),
    JSON.stringify({ models, ...extra }),
  );
  await writeFile(
    join(path, "results.json"),
    JSON.stringify({ run: { fingerprint: FINGERPRINT, ...run }, results: [] }),
  );
}
const label = { route: "OpenRouter", cost: "n/a" };
const row = (run, extra = {}) => ({
  run,
  name: "m",
  reviewer: "none (alone)",
  ...label,
  ...extra,
});
async function setup(dir) {
  await storeRun(dir, "specs/runs/one", { a: entry(90.123) });
  await storeRun(
    dir,
    "specs/runs/pair",
    { "x+r": entry(95), "y+r": entry(80) },
    { routedCount: 7 },
  );
  await storeRun(
    dir,
    "specs/runs/re",
    { a: entry(91) },
    {},
    { relabel: RELABEL },
  );
  const spec = join(dir, "specs", "spec.json");
  await writeFile(
    spec,
    JSON.stringify({
      tables: [
        {
          id: "alone",
          title: "Alone",
          rows: [row("runs/one"), row("runs/re")],
        },
        {
          id: "pairs",
          columns: ["name", "core", "routedCalls"],
          rows: [row("runs/pair", { model: "y+r" })],
        },
      ],
    }),
  );
  return spec;
}

test("tables writes markdown and provenance for every row, privately", async () => {
  await inScratch(async (dir) => {
    const spec = await setup(dir),
      out = join(dir, "out.json");
    const printed = await succeeds(["tables", "--spec", spec, "--out", out]);
    assert.match(
      printed,
      /\| m +\| OpenRouter +\| none \(alone\) +\| +90\.12 \|/,
    );
    const { tables } = JSON.parse(await readFile(out, "utf8"));
    assert.deepEqual(Object.keys(tables), ["alone", "pairs"]);
    assert.equal(tables.alone.title, "Alone");
    assert.deepEqual(tables.alone.rows[0].source, {
      run: "runs/one",
      fingerprint: FINGERPRINT,
    });
    assert.deepEqual(tables.alone.rows[1].source.relabel, RELABEL);
    assert.equal(tables.pairs.rows[0].core, 80);
    assert.equal(tables.pairs.rows[0].routedCalls, 7);
    assert.equal(
      tables.pairs.markdown.split("\n")[0],
      "| Model | Core/100 | Routed calls |",
    );
    assert.equal((await stat(out)).mode & 0o777, 0o600);
  });
});

test("tables refuses to overwrite, and fails on an ambiguous or missing run", async () => {
  await inScratch(async (dir) => {
    const spec = await setup(dir),
      out = join(dir, "out.json");
    await succeeds(["tables", "--spec", spec, "--out", out]);
    const first = await readFile(out, "utf8");
    await fails(["tables", "--spec", spec, "--out", out]);
    assert.equal(await readFile(out, "utf8"), first);
    const bad = (tablesList) =>
      writeFile(spec, JSON.stringify({ tables: tablesList }));
    await bad([{ id: "t", rows: [row("runs/pair")] }]);
    await fails(["tables", "--spec", spec, "--out", join(dir, "a.json")]);
    await bad([{ id: "t", rows: [row("runs/missing")] }]);
    await fails(["tables", "--spec", spec, "--out", join(dir, "b.json")]);
    await bad([{ id: "t", columns: ["bogus"], rows: [row("runs/one")] }]);
    await fails(["tables", "--spec", spec, "--out", join(dir, "c.json")]);
    await fails(["tables", "--spec", spec]);
    for (const name of ["a.json", "b.json", "c.json"])
      await assert.rejects(stat(join(dir, name)), { code: "ENOENT" });
  });
});
