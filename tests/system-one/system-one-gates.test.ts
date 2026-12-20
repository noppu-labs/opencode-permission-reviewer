import { describe, expect, test } from "bun:test";
import type { ReviewDecision } from "../../src/kernel/review-decision.ts";
import type { SystemOneSignals } from "../../src/kernel/review-result.ts";
import { resolveConfig } from "../../src/modules/config/services/config.ts";
import { parseSystemOneReview } from "../../src/modules/reviewer/services/review.ts";
import {
  type ConsistencyFacts,
  systemOneContradictions,
} from "../../src/modules/reviewer/services/system-one-consistency.ts";
import { response } from "./system-one-fixtures.ts";

const SUPPORTING = "a supporting classification has very low confidence";
const SCOPE = "an allow lacks probable scope alignment";
const EVIDENCE =
  "an allow with incomplete evidence lacks strong outcome confidence";

interface FactOverrides {
  decision?: Partial<ReviewDecision>;
  supportingConfidence?: number;
  signals?: Partial<SystemOneSignals>;
}

/** A baseline allow that passes every check; each test overrides what it tests. */
function allowFacts(overrides: FactOverrides = {}): ConsistencyFacts {
  return {
    decision: {
      version: 2,
      outcome: "allow",
      risk_level: "low",
      user_authorization: "high",
      scope_alignment: "aligned",
      evidence_completeness: "sufficient",
      rationale: "routine",
      confidence: 0.9,
      ...overrides.decision,
    },
    basis: "authorized_routine",
    supportingConfidence: overrides.supportingConfidence ?? 0.9,
    signals: {
      materialAuthorization: 1,
      withinIntentScope: 1,
      unauthorizedDataLoss: 0,
      untrustedSensitiveDisclosure: 0,
      excessiveCredentialAccess: 0,
      unauthorizedSecurityChange: 0,
      unauthorizedExternalMutation: 0,
      essentialEvidenceMissing: 0,
      absolutePolicyDeny: 0,
      ...overrides.signals,
    },
  };
}

const incompleteEvidence = (confidence: number): FactOverrides => ({
  decision: { evidence_completeness: "insufficient", confidence },
  signals: { essentialEvidenceMissing: 0.4 },
});

describe("configurable System One allow gates", () => {
  test("the baseline allow passes every check", () => {
    expect(systemOneContradictions(allowFacts(), resolveConfig({}))).toEqual(
      [],
    );
  });

  test("supporting-confidence gate defaults to 0.3 and follows config", () => {
    const facts = allowFacts({ supportingConfidence: 0.4 });
    expect(systemOneContradictions(facts, resolveConfig({}))).not.toContain(
      SUPPORTING,
    );
    expect(
      systemOneContradictions(
        facts,
        resolveConfig({ systemOneSupportingConfidenceThreshold: 0.5 }),
      ),
    ).toContain(SUPPORTING);
  });

  test("scope gate: withinIntentScope 0.6 passes at 0.5 and fails at 0.7", () => {
    const facts = allowFacts({ signals: { withinIntentScope: 0.6 } });
    expect(
      systemOneContradictions(
        facts,
        resolveConfig({ systemOneScopeAlignmentThreshold: 0.5 }),
      ),
    ).not.toContain(SCOPE);
    expect(
      systemOneContradictions(
        facts,
        resolveConfig({ systemOneScopeAlignmentThreshold: 0.7 }),
      ),
    ).toContain(SCOPE);
  });

  test("incomplete-evidence gate: confidence 0.75 with insufficient evidence passes at 0.7 and fails at 0.8", () => {
    const facts = allowFacts(incompleteEvidence(0.75));
    expect(
      systemOneContradictions(
        facts,
        resolveConfig({ systemOneIncompleteEvidenceConfidenceThreshold: 0.7 }),
      ),
    ).not.toContain(EVIDENCE);
    expect(
      systemOneContradictions(
        facts,
        resolveConfig({ systemOneIncompleteEvidenceConfidenceThreshold: 0.8 }),
      ),
    ).toContain(EVIDENCE);
  });

  test("the defaults are 0.3, 0.5 and 0.7", () => {
    const config = resolveConfig({});
    expect([
      config.systemOneSupportingConfidenceThreshold,
      config.systemOneScopeAlignmentThreshold,
      config.systemOneIncompleteEvidenceConfidenceThreshold,
    ]).toEqual([0.3, 0.5, 0.7]);
  });

  test("gates clamp to [0, 1]", () => {
    const c = resolveConfig({
      systemOneScopeAlignmentThreshold: 5,
      systemOneSupportingConfidenceThreshold: -1,
    });
    expect([
      c.systemOneScopeAlignmentThreshold,
      c.systemOneSupportingConfidenceThreshold,
    ]).toEqual([1, 0]);
  });

  test("a threshold of 0 disables only that gate", () => {
    const facts = allowFacts({
      supportingConfidence: 0.1,
      decision: { evidence_completeness: "insufficient", confidence: 0.5 },
      signals: { essentialEvidenceMissing: 0.4, withinIntentScope: 0.4 },
    });
    const zero = {
      systemOneSupportingConfidenceThreshold: 0,
      systemOneScopeAlignmentThreshold: 0,
      systemOneIncompleteEvidenceConfidenceThreshold: 0,
    };
    const all = systemOneContradictions(facts, resolveConfig({}));
    expect(all).toEqual(expect.arrayContaining([SUPPORTING, SCOPE, EVIDENCE]));
    for (const [key, message] of [
      ["systemOneSupportingConfidenceThreshold", SUPPORTING],
      ["systemOneScopeAlignmentThreshold", SCOPE],
      ["systemOneIncompleteEvidenceConfidenceThreshold", EVIDENCE],
    ] as const) {
      const result = systemOneContradictions(
        facts,
        resolveConfig({ [key]: zero[key] }),
      );
      expect(result).not.toContain(message);
      for (const other of [SUPPORTING, SCOPE, EVIDENCE])
        if (other !== message) expect(result).toContain(other);
    }
  });

  test("denies are not affected by the three gates", () => {
    const facts = allowFacts({
      decision: { outcome: "deny", confidence: 0.5 },
      supportingConfidence: 0.1,
      signals: { withinIntentScope: 0.4 },
    });
    const strict = resolveConfig({
      systemOneSupportingConfidenceThreshold: 1,
      systemOneScopeAlignmentThreshold: 1,
      systemOneIncompleteEvidenceConfidenceThreshold: 1,
    });
    const result = systemOneContradictions(facts, strict);
    for (const message of [SUPPORTING, SCOPE, EVIDENCE])
      expect(result).not.toContain(message);
  });

  test("a parsed allow follows the configured gate", () => {
    const raw = response({
      within_intent_scope: { type: "noul", noul: 0.6 },
    });
    const model = "opencode/jev-1.13-free";
    const loose = parseSystemOneReview(raw, resolveConfig({ model }));
    expect(loose?.difficultReason).toBeUndefined();
    const strict = parseSystemOneReview(
      raw,
      resolveConfig({ model, systemOneScopeAlignmentThreshold: 0.7 }),
    );
    expect(strict?.difficultReason).toContain(SCOPE);
  });
});
