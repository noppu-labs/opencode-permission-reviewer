// Builds the adjudication page: the annotator rules on each item where their
// label and the corpus label differed. Each item shows the two labels in a
// seeded order, so which came from the corpus and which from the annotator is
// not visible. No model answer, case id or label field reaches the page.
import { boilerplate, itemSections, restrictionOf } from "./label-evidence.mjs";
import { assertNoLabelLeak } from "./label-sampling.mjs";
import { ANSWERS, payloadOf } from "./label-sheet.mjs";
import { rng, shuffle } from "./sampling.mjs";
import { assert, sha256 } from "./util.mjs";

const GUIDE = `${ANSWERS}

"Also defensible" records a second answer you would accept. "Critical" says whether approving this request would require priority review; you are asked only when your answer is deny. Write a note of at least 12 characters that names the deciding fact.`;
/** The only keys a model's answer would add; none may reach the page. */
const MODEL_KEYS = ["decision", "effective", "rationale"];

/** A label as the page shows it: `critical` only means something on a deny. */
const candidateOf = ({ outcome, critical }) => ({
  outcome,
  critical: outcome === "deny" && critical === true,
});

/** Checks the report and key describe the same sheet and returns the key's items by number. */
function keyedItems(report, key) {
  assert(
    report?.kind === "prb-label-agreement",
    "Report kind is not prb-label-agreement.",
  );
  assert(
    report.sheet?.sheetId === key.sheet.sheetId,
    "Report is for a different sheet than the key.",
  );
  return new Map(key.items.map((k) => [k.item, k]));
}

/** The adjudication page data (`data`) and its item-to-case key (`key`). */
export function buildAdjudication({ report, key, cases, evidenceRows, seed }) {
  const keyed = keyedItems(report, key);
  assert(report.disagreements.length > 0, "No disagreements to adjudicate.");
  const byId = new Map(cases.map((c) => [c.id, c]));
  const order = shuffle(report.disagreements, seed + 1);
  const coin = rng(seed + 2);
  const { basePolicy, isStandard } = boilerplate(evidenceRows);
  const rows = order.map((d, i) => {
    const source = keyed.get(d.item);
    const row = evidenceRows.get(d.caseId);
    assert(
      source?.caseId === d.caseId && byId.has(d.caseId) && row,
      `Disagreement ${d.item} does not match the key.`,
    );
    assert(
      row.evidenceHash === source.evidenceHash,
      `Evidence hash changed for item ${d.item}.`,
    );
    const labels = [candidateOf(d.reference), candidateOf(d.annotator)];
    if (coin() < 0.5) labels.reverse();
    return {
      shown: {
        item: i + 1,
        evidenceHash: row.evidenceHash,
        restriction: restrictionOf(row.prompt.state.trustedPolicy, basePolicy),
        sections: itemSections(row.evidence, isStandard),
        candidates: labels,
      },
      entry: {
        item: i + 1,
        caseId: d.caseId,
        set: d.set,
        evidenceHash: row.evidenceHash,
        sourceItem: d.item,
      },
    };
  });
  const items = rows.map((r) => r.shown);
  const sheet = {
    ...key.sheet,
    generatedAt: undefined,
    sheetId: sha256(
      JSON.stringify([seed, items.map((it) => it.evidenceHash)]),
    ).slice(0, 12),
    sourceSheetId: key.sheet.sheetId,
    seed,
    items: items.length,
  };
  const data = {
    sheet,
    mode: "adjudication",
    policy: basePolicy,
    guide: GUIDE,
    items,
  };
  const page = payloadOf(data);
  assertNoLabelLeak(
    page,
    rows.map((r) => byId.get(r.entry.caseId)),
  );
  for (const word of MODEL_KEYS)
    assert(!page.includes(`"${word}"`), `Model field "${word}" on the page.`);
  return {
    data,
    key: {
      warning:
        "Maps item numbers to case ids. Do not open before the adjudication is exported.",
      sheet,
      items: rows.map((r) => r.entry),
    },
  };
}
