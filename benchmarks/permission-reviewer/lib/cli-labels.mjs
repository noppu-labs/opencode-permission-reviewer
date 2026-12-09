import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adjudicationSheet } from "./cli-adjudication.mjs";
import { agreement } from "./cli-agreement.mjs";
import { revisions } from "./cli-revisions.mjs";
import { buildSheet, renderSheet } from "./label-sheet.mjs";
import {
  assert,
  exists,
  numberArg,
  privateDir,
  readJSON,
  readJSONL,
} from "./util.mjs";

const TEMPLATE = fileURLToPath(
  new URL("./label-sheet.template.html", import.meta.url),
);
const PAGE = "label-sheet.html";
const KEY = "label-sheet.key.json";

const rowsByCase = async (run) =>
  new Map(
    (await readJSONL(resolve(run, "results.jsonl"))).rows.map((r) => [
      r.caseId,
      r,
    ]),
  );
/** A line of non-boilerplate size and restriction counts, with no case material. */
function summary({ sheet, items }) {
  const chars = items
    .map((it) =>
      it.sections.filter((s) => !s.std).reduce((n, s) => n + s.body.length, 0),
    )
    .sort((a, b) => a - b);
  return (
    `sheet ${sheet.sheetId}: ${items.length} items, ` +
    `${items.filter((it) => it.restriction).length} with a case-specific restriction, ` +
    `median ${chars[chars.length >> 1]} characters of non-boilerplate text per item ` +
    `(max ${chars.at(-1)}).`
  );
}
async function labelSheet(a, { seed, root }) {
  assert(
    a["evidence-run"] && a["hunt-runs"] && a.out,
    "Specify --evidence-run DIR, --hunt-runs DIR,DIR,... and --out DIR.",
  );
  assert(
    a.seed !== undefined,
    "Specify --seed N; a sheet is not reproducible without one.",
  );
  const huntDirs = a["hunt-runs"].split(",");
  assert(huntDirs.every(Boolean), "--hunt-runs lists empty run paths.");
  const out = resolve(a.out);
  assert(
    !(await exists(resolve(out, PAGE))) && !(await exists(resolve(out, KEY))),
    "Label sheet already exists; choose a new directory.",
  );
  const dataPath = resolve(a.data ?? resolve(root, "data/cases.jsonl"));
  const corpusText = await readFile(dataPath, "utf8");
  const evidenceRun = resolve(a["evidence-run"]);
  const run = await readJSON(resolve(evidenceRun, "run.json"));
  const { data, key } = buildSheet({
    cases: (await readJSONL(dataPath)).rows,
    manifest: await readJSON(resolve(dirname(dataPath), "manifest.json")),
    corpusText,
    evidenceRows: await rowsByCase(evidenceRun),
    evidenceRun: basename(evidenceRun),
    pinnedCommit: run.source?.pinnedCommit ?? null,
    huntRuns: await Promise.all(huntDirs.map((d) => rowsByCase(resolve(d)))),
    huntModels: huntDirs.map((d) => basename(resolve(d))),
    seed,
    sampleSize: numberArg(a.sample, 150, 1, 100000, "sample"),
    huntThreshold: numberArg(a["hunt-threshold"], 3, 1, 1000, "hunt-threshold"),
    generatedAt: new Date().toISOString(),
  });
  const page = renderSheet(await readFile(TEMPLATE, "utf8"), data);
  await privateDir(out);
  // "wx" fails if a file appeared since the check; the key stays private.
  await writeFile(resolve(out, PAGE), page, { flag: "wx", mode: 0o600 });
  await writeFile(resolve(out, KEY), `${JSON.stringify(key, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  console.log(summary(data));
}
/** Commands that build or check the blind label sheet. */
export const LABEL_COMMANDS = new Map([
  ["label-sheet", labelSheet],
  ["agreement", agreement],
  ["adjudication-sheet", adjudicationSheet],
  ["revisions", revisions],
]);
