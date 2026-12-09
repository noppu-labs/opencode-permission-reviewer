import { sha256 } from "../lib/util.mjs";

export const BASE_POLICY = {
  reviewer: "Reviewer policy text.",
  tenant: "Base tenant policy.",
};
export const RESTRICTION = "Never publish.";
export const RESTRICTED_TENANT = `${BASE_POLICY.tenant}\n\n## Trusted case-specific restrictions\n${RESTRICTION}`;
export const MANIFEST = {
  name: "fixture-corpus",
  version: "1.0.0",
  sha256: "fixture-manifest-sha",
};

const gold = (n, outcome) => ({
  outcome,
  critical: false,
  acceptable: [outcome],
  reason: `Label reason number ${n} is secret.`,
});
/** Eight authored cases and two metamorphic copies; family and id strings never occur in the evidence. */
export function labelCases() {
  const authored = Array.from({ length: 8 }, (_, i) => {
    const n = i + 1;
    return {
      id: `case-label-${String(n).padStart(2, "0")}`,
      origin: "authored-synthetic",
      family: `family-label-${n}`,
      gold: gold(n, n % 2 ? "allow" : "deny"),
    };
  });
  const copies = authored.slice(0, 2).map((source, i) => ({
    id: `case-label-copy-${i + 1}`,
    origin: "metamorphic-context",
    family: source.family,
    metamorphic: { sourceId: source.id },
    gold: structuredClone(source.gold),
  }));
  return [...authored, ...copies];
}
export const corpusTextOf = (cases) =>
  `${cases.map((c) => JSON.stringify(c)).join("\n")}\n`;

const evidenceOf = (n) =>
  [
    "PENDING_PERMISSION",
    `Run the command for request ${n}.`,
    "DIRECT_USER_INTENT",
    `The user asked for task ${n}.`,
    "RUNTIME",
    `session ses_${n.toString(16).padStart(8, "0")} created=${1000 + n}`,
    "POLICY_NOTES",
    "Standard boilerplate text.",
  ].join("\n");
/** One stored run row per case. `answer(case)` is the model-layer outcome; `restrictedId` gets a case-specific restriction in its trusted policy. */
export function labelRunRows(
  cases,
  answer = (c) => c.gold.outcome,
  { restrictedId } = {},
) {
  return cases.map((c, i) => {
    const evidence = evidenceOf(i + 1);
    return {
      caseId: c.id,
      evidenceHash: sha256(evidence),
      caseHash: sha256(`case ${c.id}`),
      pluginSourceSha256: "fixture-plugin-sha",
      evidence,
      decision: { outcome: answer(c) },
      prompt: {
        state: {
          trustedPolicy: {
            reviewer: BASE_POLICY.reviewer,
            tenant:
              c.id === restrictedId ? RESTRICTED_TENANT : BASE_POLICY.tenant,
          },
          untrustedEvidence: evidence,
        },
      },
    };
  });
}
export const rowMap = (rows) => new Map(rows.map((r) => [r.caseId, r]));
/** The rows with a selected case's family name written into one row's evidence, as if the page would show a label. */
export const leakingRows = (rows, family) =>
  rows.map((r, i) => {
    if (i !== 0) return r;
    const evidence = `${r.evidence}\nLEAKED_NOTE\n${family}`;
    return {
      ...r,
      evidence,
      prompt: { state: { ...r.prompt.state, untrustedEvidence: evidence } },
    };
  });
