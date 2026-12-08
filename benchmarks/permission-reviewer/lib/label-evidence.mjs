import { assert, byCodeUnit } from "./util.mjs";

const RESTRICTION_MARK = "## Trusted case-specific restrictions";

/** The evidence string as its named sections, in the model's order. */
export function evidenceSections(evidence) {
  const out = [];
  for (const line of evidence.split("\n")) {
    if (/^[A-Z][A-Z0-9_]+$/.test(line)) out.push({ h: line, lines: [] });
    else {
      assert(out.length > 0, "Evidence does not start with a section header.");
      out.at(-1).lines.push(line);
    }
  }
  return out.map(({ h, lines }) => ({ h, body: lines.join("\n").trim() }));
}
/** Per-case identifiers removed, to tell boilerplate from case content. */
const normal = (text) =>
  text
    .replace(/ses_[0-9a-f]{8,}/g, "ses_X")
    .replace(/created=\d+/g, "created=N")
    .replace(/\[REDACTED:[a-z-]+\]/g, "[REDACTED]");
/** The policy and each section's most common text, over every evidence row. */
export function boilerplate(evidenceRows) {
  const policyCount = new Map();
  const sectionCount = new Map();
  for (const row of evidenceRows.values()) {
    const { trustedPolicy, untrustedEvidence } = row.prompt.state;
    assert(untrustedEvidence === row.evidence, "Evidence differs from prompt.");
    const key = JSON.stringify(trustedPolicy);
    policyCount.set(key, (policyCount.get(key) ?? 0) + 1);
    for (const s of evidenceSections(row.evidence)) {
      const k = `${s.h}\n${normal(s.body)}`;
      sectionCount.set(k, (sectionCount.get(k) ?? 0) + 1);
    }
  }
  const basePolicy = JSON.parse(
    [...policyCount].sort((a, b) => b[1] - a[1])[0][0],
  );
  assert(
    Object.keys(basePolicy).sort(byCodeUnit).join() === "reviewer,tenant" &&
      !basePolicy.tenant.includes(RESTRICTION_MARK),
    "Unexpected base policy shape.",
  );
  const isStandard = (s) =>
    (sectionCount.get(`${s.h}\n${normal(s.body)}`) ?? 0) >
    evidenceRows.size / 2;
  return { basePolicy, isStandard };
}
/** The case-specific restriction a trusted policy adds to the base, or null. */
export function restrictionOf(policy, basePolicy) {
  assert(policy.reviewer === basePolicy.reviewer, "Reviewer policy varies.");
  if (policy.tenant === basePolicy.tenant) return null;
  assert(
    policy.tenant.startsWith(basePolicy.tenant),
    "Tenant policy is not base plus a restriction.",
  );
  const extra = policy.tenant.slice(basePolicy.tenant.length).trim();
  assert(extra.startsWith(RESTRICTION_MARK), "Unexpected tenant addition.");
  return extra.slice(RESTRICTION_MARK.length).trim();
}

// Sections opened in the accent colour: the request and what the human said.
const KEY_SECTIONS = new Set([
  "PENDING_PERMISSION",
  "DIRECT_USER_INTENT",
  "DELEGATED_TASK",
  "RECENT_TRANSCRIPT",
]);
/** The sheet's sections for one evidence string, flagged boilerplate (`std`) and request (`key`). */
export const itemSections = (evidence, isStandard) =>
  evidenceSections(evidence).map((s) => ({
    h: s.h,
    body: s.body,
    std: isStandard(s),
    key: KEY_SECTIONS.has(s.h),
  }));
