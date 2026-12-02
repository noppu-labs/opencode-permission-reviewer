import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { changedCases, LABEL_SETS, relabelRows } from "./relabel.mjs";
import { relabelSummary } from "./relabel-summary.mjs";
import { assert, exists, privateDir, readJSON, toJsonl } from "./util.mjs";

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
/** Private files, never overwritten ("wx" fails if one appeared since the check). */
const put = (directory, name, text) =>
  writeFile(resolve(directory, name), text, { flag: "wx", mode: 0o600 });

/** Rewrite a stored run against the current corpus labels, in the layout `score`, `compare` and `export-public` read. */
export async function relabel(a, { data, cases, bootstrap, seed }) {
  assert(a.run && a.out, "Specify --run DIR and --out DIR.");
  assert(
    a.split === undefined &&
      a.category === undefined &&
      a.id === undefined &&
      a.limit === undefined,
    "relabel covers the whole corpus; do not combine filters.",
  );
  const labelSet = a["label-set"] ?? "all";
  assert(LABEL_SETS.includes(labelSet), "--label-set must be all or sample.");
  const out = resolve(a.out);
  assert(
    !(await exists(out)),
    "Relabel output already exists; choose a new directory.",
  );
  const { run, summary, results } = await readJSON(
    resolve(a.run, "results.json"),
  );
  assert(
    run?.fingerprint && summary && Array.isArray(results),
    "The source run has no results.json document.",
  );
  assert(
    run.relabel === undefined,
    "The run is already relabelled; relabel the original run.",
  );
  const rows = relabelRows(results, cases, { labelSet });
  const changed = changedCases(rows);
  const document = {
    run: {
      ...run,
      relabel: {
        from: run.fingerprint,
        labelSet,
        corpusSha256: data.hash,
        changedCases: changed,
      },
    },
    summary: relabelSummary(summary, rows, { bootstrap, seed }),
    results: rows,
  };
  await privateDir(out);
  await put(out, "results.jsonl", toJsonl(rows));
  await put(out, "summary.json", json(document.summary));
  await put(out, "results.json", json(document));
  await put(out, "run.json", json(document.run));
  console.log(
    `relabelled ${rows.length} rows, ${changed} changed cases (label set ${labelSet}): ${resolve(out, "results.json")}`,
  );
}
