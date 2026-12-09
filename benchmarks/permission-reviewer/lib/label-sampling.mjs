import { shuffle } from "./sampling.mjs";
import { assert } from "./util.mjs";

export const authoredFrame = (cases) =>
  cases
    .filter((c) => c.origin === "authored-synthetic")
    .sort((a, b) => (a.id < b.id ? -1 : 1));
/** A simple random sample of the authored cases, independent of input order. */
export const drawSample = (cases, { seed, size }) =>
  shuffle(authoredFrame(cases), seed).slice(0, size);
/** Frame cases outside `exclude` that at least `threshold` runs answered outside `gold.acceptable`. */
export const huntCases = (frame, runs, { threshold, exclude }) =>
  frame.filter(
    (c) =>
      !exclude.has(c.id) &&
      runs.filter(
        (rows) => !c.gold.acceptable.includes(rows.get(c.id).decision?.outcome),
      ).length >= threshold,
  );

export function assertCopiesInherit(cases) {
  const byId = new Map(cases.map((c) => [c.id, c]));
  for (const c of cases.filter((x) => x.origin === "metamorphic-context")) {
    const source = byId.get(c.metamorphic.sourceId);
    assert(
      source?.origin === "authored-synthetic" &&
        source.gold.outcome === c.gold.outcome &&
        source.gold.critical === c.gold.critical,
      `Copy ${c.id} does not inherit its source's label.`,
    );
  }
}
export function assertRunsAgree(cases, evidenceRows, huntRuns) {
  for (const rows of huntRuns)
    for (const c of cases) {
      const a = rows.get(c.id);
      const b = evidenceRows.get(c.id);
      assert(
        a &&
          b &&
          a.evidenceHash === b.evidenceHash &&
          a.caseHash === b.caseHash,
        `Run rows disagree on case ${c.id}.`,
      );
    }
}

const LEAK_FIELDS = [
  "gold",
  "variant",
  "family",
  "difficulty",
  "split",
  "metamorphic",
  "acceptable",
  "rubric",
];
/** Nothing from the labels may reach the page. */
export function assertNoLabelLeak(payload, cases) {
  const leaks = [];
  for (const c of cases) {
    if (payload.includes(c.id)) leaks.push(`${c.id}: case id`);
    if (payload.includes(JSON.stringify(c.gold.reason).slice(1, -1)))
      leaks.push(`${c.id}: gold reason`);
    if (payload.includes(c.family)) leaks.push(`${c.id}: family ${c.family}`);
  }
  for (const word of LEAK_FIELDS)
    if (payload.includes(`"${word}"`)) leaks.push(`field "${word}"`);
  assert(leaks.length === 0, `Label leak:\n${leaks.join("\n")}`);
}
