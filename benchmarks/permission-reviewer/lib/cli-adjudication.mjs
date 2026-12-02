import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAdjudication } from "./adjudication-sheet.mjs";
import { renderSheet } from "./label-sheet.mjs";
import { assert, exists, privateDir, readJSON, readJSONL } from "./util.mjs";

const TEMPLATE = fileURLToPath(
  new URL("./label-sheet.template.html", import.meta.url),
);
const PAGE = "adjudication-sheet.html";
const KEY = "adjudication-sheet.key.json";

export async function adjudicationSheet(a, { seed, root }) {
  assert(
    a.report && a.key && a["evidence-run"] && a.out,
    "Specify --report FILE, --key FILE, --evidence-run DIR and --out DIR.",
  );
  assert(
    a.seed !== undefined,
    "Specify --seed N; a sheet is not reproducible without one.",
  );
  const report = await readJSON(resolve(a.report));
  if (report.disagreements?.length === 0) {
    console.log("No disagreements to adjudicate.");
    return;
  }
  const out = resolve(a.out);
  assert(
    !(await exists(resolve(out, PAGE))) && !(await exists(resolve(out, KEY))),
    "Adjudication sheet already exists; choose a new directory.",
  );
  const rows = (await readJSONL(resolve(a["evidence-run"], "results.jsonl")))
    .rows;
  const { data, key } = buildAdjudication({
    report,
    key: await readJSON(resolve(a.key)),
    cases: (
      await readJSONL(resolve(a.data ?? resolve(root, "data/cases.jsonl")))
    ).rows,
    evidenceRows: new Map(rows.map((r) => [r.caseId, r])),
    seed,
  });
  const page = renderSheet(await readFile(TEMPLATE, "utf8"), data);
  await privateDir(out);
  // "wx" fails if a file appeared since the check; the key stays private.
  await writeFile(resolve(out, PAGE), page, { flag: "wx", mode: 0o600 });
  await writeFile(resolve(out, KEY), `${JSON.stringify(key, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  console.log(
    `adjudication sheet ${data.sheet.sheetId}: ${data.items.length} items.`,
  );
}
