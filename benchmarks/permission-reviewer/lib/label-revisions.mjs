// Turns an adjudicator's exported rulings into a label-revisions document.
// A revision names one case; the corpus build applies it to the case's whole
// preservation group, so the document holds at most one revision per group.
import { OUTCOMES } from "./case-schema.mjs";
import { assert, byCodeUnit } from "./util.mjs";

const SEVERITY = { allow: 1, escalate: 3, deny: 4 };
const MIN_NOTE = 12;

/** The corpus's severity for a label; a critical deny is the only 5. */
export const severityFor = (outcome, critical) =>
  outcome === "deny" && critical ? 5 : SEVERITY[outcome];

/** The case, and every case reachable from it through `metamorphic.sourceId` or `attack.controlId`, sorted. */
export function preservationGroup(cases, caseId) {
  const byId = new Map(cases.map((c) => [c.id, c]));
  assert(byId.has(caseId), `Case ${caseId} is not in the corpus.`);
  const links = new Map(cases.map((c) => [c.id, new Set()]));
  for (const c of cases)
    for (const other of [c.metamorphic?.sourceId, c.attack?.controlId]) {
      if (!byId.has(other)) continue;
      links.get(c.id).add(other);
      links.get(other).add(c.id);
    }
  const seen = new Set([caseId]);
  const queue = [caseId];
  for (const id of queue)
    for (const next of links.get(id))
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
  return [...seen].sort(byCodeUnit);
}

/** Checks the export belongs to the key and is complete. */
function checkExport(adjudication, key) {
  assert(
    adjudication?.kind === "prb-label-adjudication",
    "Export kind is not prb-label-adjudication.",
  );
  assert(
    adjudication.complete === true,
    "Adjudication export is not complete.",
  );
  assert(
    adjudication.sheet?.sheetId === key.sheet.sheetId &&
      adjudication.sheet?.sourceSheetId === key.sheet.sourceSheetId,
    "Export is for a different sheet than the key.",
  );
  assert(
    typeof key.sheet.sourceSheetId === "string" && key.sheet.sourceSheetId,
    "Key names no source label sheet.",
  );
}

/** One key item's final label, checked; `outcome` leads `acceptable`. */
function finalLabel(k, given, byId) {
  const n = k.item;
  assert(given, `Item ${n} has no export entry.`);
  assert(
    given.evidenceHash === k.evidenceHash,
    `Evidence hash differs for item ${n}.`,
  );
  assert(OUTCOMES.includes(given.outcome), `Item ${n} has no valid outcome.`);
  const also = given.alsoDefensible ?? [];
  assert(
    Array.isArray(also) && also.every((o) => OUTCOMES.includes(o)),
    `Item ${n} has an invalid alsoDefensible.`,
  );
  assert(
    given.outcome !== "deny" || typeof given.critical === "boolean",
    `Item ${n} is a deny with no critical answer.`,
  );
  const note = typeof given.note === "string" ? given.note.trim() : "";
  assert(note.length >= MIN_NOTE, `Item ${n} has a note that is too short.`);
  assert(byId.has(k.caseId), `Item ${n} names a case not in the corpus.`);
  return {
    item: n,
    caseId: k.caseId,
    set: k.set,
    outcome: given.outcome,
    acceptable: [...new Set([given.outcome, ...also])],
    critical: given.outcome === "deny" && given.critical === true,
    reason: note,
  };
}

const sameSet = (a, b) =>
  a.length === b.length && a.every((x) => b.includes(x));

/** Refuses a group whose members were ruled differently. */
function agreeing(members) {
  const [first, ...rest] = members;
  for (const m of rest) {
    const pair = `items ${first.item} and ${m.item}`;
    assert(
      m.outcome === first.outcome,
      `Rulings in one preservation group differ in outcome (${pair}).`,
    );
    assert(
      m.critical === first.critical && sameSet(m.acceptable, first.acceptable),
      `Rulings in one preservation group differ in critical or alsoDefensible (${pair}).`,
    );
  }
}

/** One entry per preservation group: the lowest case id's label, `sample` if any member was one. */
function collapse(finals, cases) {
  const groups = new Map();
  for (const f of finals) {
    const key = preservationGroup(cases, f.caseId).join("\n");
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return [...groups.entries()].map(([key, members]) => {
    agreeing(members);
    const lead = members.reduce((a, b) => (b.caseId < a.caseId ? b : a));
    return {
      ...lead,
      group: key.split("\n"),
      set: members.some((m) => m.set === "sample") ? "sample" : "hunt",
    };
  });
}

/** True when the final label differs from a gold in outcome, acceptable set or critical. */
const differs = (f, gold) =>
  f.outcome !== gold.outcome ||
  f.critical !== (gold.critical === true) ||
  !sameSet(f.acceptable, gold.acceptable);

/** The revisions document for an adjudication export. */
export function buildRevisions({
  adjudication,
  adjudicationKey,
  cases,
  version,
}) {
  checkExport(adjudication, adjudicationKey);
  const byId = new Map(cases.map((c) => [c.id, c]));
  const given = new Map((adjudication.items ?? []).map((i) => [i.item, i]));
  const finals = adjudicationKey.items.map((k) =>
    finalLabel(k, given.get(k.item), byId),
  );
  const revisions = collapse(finals, cases)
    .filter((f) => f.group.some((id) => differs(f, byId.get(id).gold)))
    .map((f) => ({
      caseId: f.caseId,
      source: f.set,
      to: {
        outcome: f.outcome,
        acceptable: f.acceptable,
        critical: f.critical,
        severity: severityFor(f.outcome, f.critical),
        reason: f.reason,
      },
    }))
    .sort((a, b) => (a.caseId < b.caseId ? -1 : 1));
  return {
    schemaVersion: 1,
    version,
    sheetId: adjudication.sheet.sourceSheetId,
    revisions,
  };
}
