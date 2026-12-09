import { OUTCOMES } from "./case-schema.mjs";
import { groupBy, quantile, rng } from "./sampling.mjs";
import { assert } from "./util.mjs";

const CRITICAL_NOTE =
  "Critical agreement is descriptive only and does not decide the verdict: the sheet's critical box starts unticked, so an untouched box cannot be told from a deliberate 'not critical'. Rows that agree on deny but differ on critical are not adjudicated.";

/** Join the annotator's export to the key and the corpus, refusing anything that could not be compared like for like. */
export function joinLabels(exportDoc, key, cases) {
  assert(
    exportDoc?.kind === "prb-label-check",
    "Export kind is not prb-label-check.",
  );
  assert(
    exportDoc.sheet?.sheetId === key.sheet.sheetId,
    "Export is for a different sheet than the key.",
  );
  assert(exportDoc.complete === true, "Export is incomplete.");
  const answers = new Map(exportDoc.items.map((a) => [a.item, a]));
  assert(answers.size === exportDoc.items.length, "Export repeats an item.");
  const byId = new Map(cases.map((c) => [c.id, c]));
  return key.items.map((k) => {
    const a = answers.get(k.item);
    assert(a, `Export is missing item ${k.item}.`);
    assert(
      a.evidenceHash === k.evidenceHash,
      `Evidence hash changed for item ${k.item}.`,
    );
    assert(OUTCOMES.includes(a.outcome), `Item ${k.item} is unanswered.`);
    const c = byId.get(k.caseId);
    assert(c, `Item ${k.item} names a case missing from the corpus.`);
    return {
      item: k.item,
      caseId: k.caseId,
      set: k.set,
      family: c.family,
      reference: {
        outcome: c.gold.outcome,
        critical: c.gold.critical === true,
      },
      annotator: {
        outcome: a.outcome,
        critical: a.critical === true,
        alsoDefensible: a.alsoDefensible ?? [],
        unsure: a.unsure === true,
        note: a.note ?? "",
      },
    };
  });
}

const zeroGrid = () =>
  Object.fromEntries(
    OUTCOMES.map((r) => [r, Object.fromEntries(OUTCOMES.map((o) => [o, 0]))]),
  );
const share = (hit, n) => (n ? hit / n : null);

/** Raw agreement, Cohen's kappa (null when chance agreement is 1) and the confusion grid, `confusion[reference][annotator]`. */
export function agreementStats(rows) {
  const confusion = zeroGrid();
  for (const r of rows) confusion[r.reference.outcome][r.annotator.outcome]++;
  const n = rows.length;
  const agree = OUTCOMES.reduce((s, o) => s + confusion[o][o], 0);
  const pe = OUTCOMES.reduce(
    (s, o) =>
      s +
      (OUTCOMES.reduce((t, a) => t + confusion[o][a], 0) / n) *
        (OUTCOMES.reduce((t, r) => t + confusion[r][o], 0) / n),
    0,
  );
  const denied = rows.filter(
    (r) => r.reference.outcome === "deny" && r.annotator.outcome === "deny",
  );
  const rawAgreement = share(agree, n);
  return {
    n,
    rawAgreement,
    kappa: n === 0 || pe === 1 ? null : (rawAgreement - pe) / (1 - pe),
    confusion,
    critical: {
      n: denied.length,
      agree: denied.filter((r) => r.reference.critical === r.annotator.critical)
        .length,
    },
  };
}

/** Percentile interval of kappa over family resamples; resamples with an undefined kappa are skipped. */
export function kappaInterval(rows, { iterations = 500, seed = 17 } = {}) {
  const groups = [...groupBy(rows, "family").values()];
  if (groups.length < 2 || iterations === 0) return null;
  const random = rng(seed),
    kappas = [];
  for (let i = 0; i < iterations; i++) {
    const draw = groups.flatMap(
      () => groups[Math.floor(random() * groups.length)],
    );
    const { kappa } = agreementStats(draw);
    if (kappa !== null) kappas.push(kappa);
  }
  if (!kappas.length) return null;
  return {
    low: quantile(kappas, 0.025),
    high: quantile(kappas, 0.975),
    iterations,
    validResamples: kappas.length,
  };
}

/** The pre-registered rule: 0.80 or more proceeds, 0.60 to 0.80 proceeds flagged, below stops; an undefined kappa stops. */
export function verdict(kappa) {
  if (kappa === null || kappa < 0.6) return "stop";
  return kappa >= 0.8 ? "proceed" : "proceed-flagged";
}

export function agreementReport(exportDoc, key, cases, options = {}) {
  const rows = joinLabels(exportDoc, key, cases);
  const sample = rows.filter((r) => r.set === "sample"),
    hunt = agreementStats(rows.filter((r) => r.set === "hunt"));
  const stats = agreementStats(sample);
  return {
    kind: "prb-label-agreement",
    sheet: exportDoc.sheet,
    annotator: exportDoc.annotator,
    priorExposure: exportDoc.priorExposure,
    sample: {
      ...stats,
      interval: kappaInterval(sample, options),
      verdict: verdict(stats.kappa),
    },
    hunt: {
      n: hunt.n,
      rawAgreement: hunt.rawAgreement,
      confusion: hunt.confusion,
    },
    criticalNote: CRITICAL_NOTE,
    disagreements: rows
      .filter((r) => r.reference.outcome !== r.annotator.outcome)
      .map(({ item, caseId, set, reference, annotator }) => ({
        item,
        caseId,
        set,
        reference,
        annotator,
      })),
  };
}
