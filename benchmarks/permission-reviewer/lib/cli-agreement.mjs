import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { agreementReport } from "./agreement.mjs";
import { assert, exists, readJSON, readJSONL } from "./util.mjs";

const fixed = (x) => (x === null ? "undefined" : x.toFixed(3));

/** Sample figures and the disagreement count, with nothing per case. */
function summary({ sample, disagreements }) {
  const { interval: i } = sample;
  return [
    `sample n=${sample.n}, raw agreement ${fixed(sample.rawAgreement)}, kappa ${fixed(sample.kappa)}`,
    i
      ? `95% interval ${fixed(i.low)} to ${fixed(i.high)} (${i.validResamples} of ${i.iterations} resamples)`
      : "95% interval not available",
    `verdict ${sample.verdict}`,
    `${disagreements.length} disagreements`,
  ].join("; ");
}
export async function agreement(a, { seed, bootstrap, root }) {
  assert(
    a.labels && a.key && a.out,
    "Specify --labels FILE, --key FILE and --out FILE.",
  );
  const out = resolve(a.out);
  assert(
    !(await exists(out)),
    "Agreement report already exists; choose a new file.",
  );
  const cases = (
    await readJSONL(resolve(a.data ?? resolve(root, "data/cases.jsonl")))
  ).rows;
  const report = agreementReport(
    await readJSON(resolve(a.labels)),
    await readJSON(resolve(a.key)),
    cases,
    { iterations: bootstrap, seed },
  );
  // "wx" fails if the file appeared since the check; the report names cases, so it stays private.
  await writeFile(out, `${JSON.stringify(report, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  console.log(summary(report));
}
