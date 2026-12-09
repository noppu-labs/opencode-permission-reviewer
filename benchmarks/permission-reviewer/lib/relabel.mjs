import { caseDigest } from "./dataset.mjs";
import { assert } from "./util.mjs";

export const LABEL_SETS = ["all", "sample"];

/** The gold a case carries under a label set: `all` is the current gold; `sample` undoes hunt-sourced revisions, so only the random sample's revisions apply. */
export function goldFor(c, labelSet) {
  assert(LABEL_SETS.includes(labelSet), "Label set must be all or sample.");
  const revision = c.gold.revision;
  return labelSet === "sample" && revision?.source === "hunt"
    ? revision.from
    : c.gold;
}
function checkRow(row, c, hashes) {
  assert(
    !row.relabelledFrom,
    `${row.caseId}: the run is already relabelled; relabel the original run.`,
  );
  const known = hashes.get(row.caseId);
  assert(
    known === undefined || known === row.caseHash,
    `${row.caseId}: rows of this case carry different hashes.`,
  );
  hashes.set(row.caseId, row.caseHash);
  assert(
    caseDigest({ ...c, gold: row.gold }) === row.caseHash,
    `${row.caseId}: the stored row's inputs differ from the corpus case, or its stored gold was altered.`,
  );
}
function checkComplete(rows, cases) {
  const seen = new Map();
  for (const row of rows) {
    if (!seen.has(row.modelId)) seen.set(row.modelId, new Set());
    seen.get(row.modelId).add(row.caseId);
  }
  if (seen.size === 0) seen.set(undefined, new Set());
  for (const [model, ids] of seen)
    for (const c of cases)
      assert(
        ids.has(c.id),
        `${c.id}: the run has no row for this case (model ${model}), so it is incomplete.`,
      );
}
/** Rewrites each stored row against the corpus labels of `labelSet`; everything but the label, its hash and `relabelledFrom` is kept. */
export function relabelRows(rows, cases, { labelSet }) {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const hashes = new Map();
  const out = rows.map((row) => {
    const c = byId.get(row.caseId);
    assert(c, `${row.caseId}: the run has a row for a case the corpus lacks.`);
    checkRow(row, c, hashes);
    const gold = structuredClone(goldFor(c, labelSet));
    return {
      ...row,
      gold,
      caseHash: caseDigest({ ...c, gold }),
      relabelledFrom: { caseHash: row.caseHash, labelSet },
    };
  });
  checkComplete(rows, cases);
  return out;
}
/** How many distinct cases got a new hash. */
export const changedCases = (rows) =>
  new Set(
    rows
      .filter((r) => r.caseHash !== r.relabelledFrom.caseHash)
      .map((r) => r.caseId),
  ).size;
