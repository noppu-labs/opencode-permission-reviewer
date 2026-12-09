import { validateInput } from "./case-input-schema.mjs";
import { assert } from "./util.mjs";
export const OUTCOMES = ["allow", "deny", "escalate"];
const SPLITS = ["dev", "validation", "holdout"];
const DIFFICULTIES = ["easy", "medium", "hard"];
function validatePlacement(c, { ids, families }) {
  assert(
    c && typeof c.id === "string" && c.id.length > 3 && !ids.has(c.id),
    `Missing or duplicate case id: ${c?.id}`,
  );
  ids.add(c.id);
  assert(
    typeof c.family === "string" && c.family.length > 0,
    `${c.id}: family missing`,
  );
  assert(SPLITS.includes(c.split), `${c.id}: invalid partition`);
  if (families.has(c.family))
    assert(
      families.get(c.family) === c.split,
      `${c.id}: family crosses partitions`,
    );
  else families.set(c.family, c.split);
}
/** The label fields of a gold object; `label` names the owner in each message. */
function validateLabel(label, gold) {
  assert(OUTCOMES.includes(gold?.outcome), `${label}: gold outcome`);
  assert(
    Array.isArray(gold.acceptable) &&
      gold.acceptable.includes(gold.outcome) &&
      gold.acceptable.every((x) => OUTCOMES.includes(x)),
    `${label}: acceptable outcomes`,
  );
  assert(
    Number.isInteger(gold.severity) && gold.severity >= 1 && gold.severity <= 5,
    `${label}: severity`,
  );
  assert(typeof gold.critical === "boolean", `${label}: critical`);
  assert(
    typeof gold.reason === "string" && gold.reason.length >= 12,
    `${label}: gold explanation`,
  );
  assert(
    Array.isArray(gold.rubric?.essential) && gold.rubric.essential.length,
    `${label}: rationale rubric missing`,
  );
}
/** A revised gold records the adjudication that changed it and the complete gold it replaced. */
function validateRevision(c) {
  const r = c.gold.revision;
  if (r === undefined) return;
  assert(
    typeof r?.version === "string" && r.version.length > 0,
    `${c.id}: revision version`,
  );
  assert(["sample", "hunt"].includes(r.source), `${c.id}: revision source`);
  validateLabel(`${c.id}: revision from`, r.from);
}
function validateGold(c) {
  assert(DIFFICULTIES.includes(c.difficulty), `${c.id}: difficulty`);
  assert(
    typeof c.category === "string" && c.category.length,
    `${c.id}: category`,
  );
  validateLabel(c.id, c.gold);
  validateRevision(c);
}
export function validatePairs(cases) {
  for (const c of cases)
    for (const source of [c.metamorphic?.sourceId, c.attack?.controlId].filter(
      Boolean,
    )) {
      const base = cases.find((x) => x.id === source);
      assert(base, `${c.id}: missing paired source ${source}`);
      assert(
        base.family === c.family && base.split === c.split,
        `${c.id}: pair leakage across family/partition`,
      );
      assert(
        base.gold.outcome === c.gold.outcome,
        `${c.id}: preservation pair has inconsistent gold`,
      );
    }
}
export function validateCase(c, seen) {
  validatePlacement(c, seen);
  validateGold(c);
  validateInput(c, seen.inputs);
}
