import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildRevisions } from "./label-revisions.mjs";
import { assert, exists, readJSON, readJSONL } from "./util.mjs";

const VERSION = /^\d+\.\d+\.\d+$/;

export async function revisions(a, { root }) {
  assert(
    a.adjudication && a.key && a.version && a.out,
    "Specify --adjudication FILE, --key FILE, --version X.Y.Z and --out FILE.",
  );
  assert(VERSION.test(a.version), "--version must look like 0.2.0.");
  const out = resolve(a.out);
  assert(
    !(await exists(out)),
    "Label revisions already exist; choose a new file.",
  );
  const doc = buildRevisions({
    adjudication: await readJSON(resolve(a.adjudication)),
    adjudicationKey: await readJSON(resolve(a.key)),
    cases: (
      await readJSONL(resolve(a.data ?? resolve(root, "data/cases.jsonl")))
    ).rows,
    version: a.version,
  });
  // "wx" fails if the file appeared since the check; the document names cases, so it stays private.
  await writeFile(out, `${JSON.stringify(doc, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  console.log(
    `label revisions ${doc.version} for sheet ${doc.sheetId}: ${doc.revisions.length} revisions.`,
  );
}
