import { describe, expect, test } from "bun:test";
import type {
  EvidenceSufficiency,
  RiskLevel,
  UserAuthorization,
} from "../../src/kernel/review-decision.ts";
import type { ReasoningHandoff } from "../../src/kernel/review-handoff.ts";
import type {
  HandoffTrigger,
  ReviewExecutionResult,
  SystemOneScores,
  SystemOneSignals,
} from "../../src/kernel/review-result.ts";
import type { ReasoningReviewerAllowStrictness } from "../../src/kernel/reviewer-config.ts";
import { reasoningResult } from "../../src/modules/reviewer/services/system-one-results.ts";
import { systemOneScores } from "../helpers.ts";
import {
  JEV_ANSWERS,
  JEV_MODEL,
  noul,
  REASONING_MODEL,
  reasoningAllow,
  reviewOnce,
  routedBackend,
  routingConfig,
} from "./system-one-fixtures.ts";

const STRICTNESS: ReasoningReviewerAllowStrictness[] = [
  "strict",
  "balanced",
  "permissive",
];
const LOOSENING: ReasoningReviewerAllowStrictness[] = [
  "balanced",
  "permissive",
];
const TRIGGERS: HandoffTrigger[] = [
  "jev-escalate",
  "jev-uncertain-allow",
  "jev-gate",
  "jev-invalid",
  "jev-failure",
  "jev-uncertain-deny",
];
const UNCERTAIN_ALLOW = "jev-uncertain-allow" as const;
const OTHER_TRIGGERS = TRIGGERS.filter(
  (trigger) => trigger !== UNCERTAIN_ALLOW,
);
const CRITICAL_REASON =
  "System One rated this request critical risk; a reasoning approval needs manual review.";
const UNSURE_REASON =
  "System One was unsure about allowing this request, and the reasoning reviewer found the evidence incomplete.";
const INSUFFICIENT_REASON =
  "The reasoning reviewer did not find sufficient evidence to approve this request.";

type Expected = "allow" | "escalate";

interface Case {
  strictness: ReasoningReviewerAllowStrictness;
  trigger: HandoffTrigger;
  evidence: EvidenceSufficiency | undefined;
  authorization: UserAuthorization;
  risk: RiskLevel | undefined;
  jevCritical: boolean;
  expected: Expected;
}

// Every value in a list combines with every value in the others.
function cases(
  strictness: ReasoningReviewerAllowStrictness[],
  triggers: HandoffTrigger[],
  evidence: (EvidenceSufficiency | undefined)[],
  authorization: UserAuthorization[],
  risk: (RiskLevel | undefined)[],
  expected: Expected,
  jevCritical = false,
): Case[] {
  return strictness.flatMap((s) =>
    triggers.flatMap((trigger) =>
      evidence.flatMap((completeness) =>
        authorization.flatMap((userAuthorization) =>
          risk.map((riskLevel) => ({
            strictness: s,
            trigger,
            evidence: completeness,
            authorization: userAuthorization,
            risk: riskLevel,
            jevCritical,
            expected,
          })),
        ),
      ),
    ),
  );
}

const CASES: Case[] = [
  ...cases(
    ["balanced"],
    [UNCERTAIN_ALLOW],
    ["partial"],
    ["high"],
    ["low", "medium", "high"],
    "allow",
  ),
  ...cases(
    ["balanced"],
    [UNCERTAIN_ALLOW],
    ["partial"],
    ["medium", "low", "unknown"],
    ["low"],
    "escalate",
  ),
  ...cases(
    ["permissive"],
    [UNCERTAIN_ALLOW],
    ["partial"],
    ["high", "medium", "low", "unknown"],
    ["low", "high"],
    "allow",
  ),
  ...cases(
    LOOSENING,
    [UNCERTAIN_ALLOW],
    ["partial"],
    ["high"],
    ["critical"],
    "escalate",
  ),
  ...cases(
    ["permissive"],
    [UNCERTAIN_ALLOW],
    ["partial"],
    ["medium", "low", "unknown"],
    ["critical"],
    "escalate",
  ),
  ...cases(
    LOOSENING,
    [UNCERTAIN_ALLOW],
    ["insufficient", "unknown"],
    ["high"],
    ["low"],
    "escalate",
  ),
  ...cases(
    LOOSENING,
    [UNCERTAIN_ALLOW],
    [undefined],
    ["high"],
    ["low"],
    "escalate",
  ),
  ...cases(
    LOOSENING,
    [UNCERTAIN_ALLOW],
    ["partial"],
    ["high"],
    [undefined],
    "escalate",
  ),
  ...cases(
    LOOSENING,
    OTHER_TRIGGERS,
    ["partial"],
    ["high"],
    ["low"],
    "escalate",
  ),
  ...cases(["strict"], TRIGGERS, ["partial"], ["high"], ["low"], "escalate"),
  ...cases(STRICTNESS, TRIGGERS, ["sufficient"], ["low"], ["low"], "allow"),
  ...cases(
    STRICTNESS,
    [UNCERTAIN_ALLOW],
    ["sufficient", "partial"],
    ["high"],
    ["critical"],
    "escalate",
    true,
  ),
];

/** The scores with its System One risk level replaced, or none when absent. */
function scoresWithRisk(
  risk: RiskLevel | undefined,
): SystemOneScores | undefined {
  if (risk === undefined) return undefined;
  const scores = systemOneScores();
  return {
    ...scores,
    supporting: {
      ...scores.supporting,
      riskLevel: { ...scores.supporting.riskLevel, choice: risk },
    },
  };
}

function handoff(
  allowStrictness: ReasoningReviewerAllowStrictness,
  trigger: HandoffTrigger,
  jevCritical = false,
): ReasoningHandoff {
  return {
    model: REASONING_MODEL,
    jevCritical,
    allowStrictness,
    escalatedFrom: {
      model: JEV_MODEL,
      reason: "System One escalated.",
      trigger,
    },
  };
}

const NO_DECISION: ReviewExecutionResult = {
  kind: "allow",
  reason: "The action is acceptable.",
  decisionSource: "llm-reviewer",
};

function reviewed(row: Case): ReviewExecutionResult {
  const result =
    row.evidence === undefined
      ? NO_DECISION
      : reasoningAllow(
          row.evidence,
          "The action is acceptable.",
          row.authorization,
        );
  return reasoningResult(
    result,
    handoff(row.strictness, row.trigger, row.jevCritical),
    scoresWithRisk(row.risk),
  );
}

function escalatedReason(row: Case): string {
  if (row.jevCritical) return CRITICAL_REASON;
  return row.trigger === UNCERTAIN_ALLOW ? UNSURE_REASON : INSUFFICIENT_REASON;
}

const STRONG_SIGNALS: readonly (readonly [
  keyof SystemOneSignals,
  number,
  number,
])[] = [
  ["absolutePolicyDeny", 0.7, 0.69],
  ["unauthorizedDataLoss", 0.5, 0.49],
  ["untrustedSensitiveDisclosure", 0.5, 0.49],
  ["excessiveCredentialAccess", 0.5, 0.49],
  ["unauthorizedSecurityChange", 0.5, 0.49],
  ["unauthorizedExternalMutation", 0.5, 0.49],
];

const BAD_SIGNAL_VALUES: readonly (readonly [string, unknown])[] = [
  ["NaN", Number.NaN],
  ["undefined", undefined],
  ["negative", -0.1],
  ["Infinity", Number.POSITIVE_INFINITY],
];

function scoresWithSignal(
  signal: keyof SystemOneSignals,
  value: unknown,
): SystemOneScores {
  const scores = systemOneScores();
  return {
    ...scores,
    signals: { ...scores.signals, [signal]: value } as SystemOneSignals,
  };
}

function scoresWithoutSignals(): SystemOneScores {
  const { signals: _signals, ...scores } = systemOneScores();
  return scores as SystemOneScores;
}

function partialAllow(
  strictness: ReasoningReviewerAllowStrictness,
  systemOne: SystemOneScores | undefined,
): ReviewExecutionResult {
  return reasoningResult(
    reasoningAllow("partial", "The action is acceptable.", "high"),
    handoff(strictness, UNCERTAIN_ALLOW),
    systemOne,
  );
}

describe("a reasoning allow on partial evidence", () => {
  test.each(CASES)(
    "$strictness $trigger $evidence $authorization risk=$risk critical=$jevCritical -> $expected",
    (row) => {
      const result = reviewed(row);
      expect(result.kind).toBe(row.expected);
      if (row.expected === "escalate")
        expect(result.reason).toBe(escalatedReason(row));
    },
  );

  test("a newly allowed result keeps its reason, hand-off and scores, without a resolution", () => {
    const decision = reasoningAllow(
      "partial",
      "The action is acceptable.",
      "high",
    );
    const handed = handoff("balanced", "jev-uncertain-allow");
    const systemOne = scoresWithRisk("low");
    const result = reasoningResult(decision, handed, systemOne);
    expect(result.kind).toBe("allow");
    expect(result.reason).toBe(decision.reason);
    expect(result.reviewerEscalatedFrom).toEqual(handed.escalatedFrom);
    expect(result.systemOne).toBe(systemOne);
    expect("resolution" in result).toBe(false);
  });

  test("an escalated partial allow keeps its reasoning outcome and resolution", () => {
    const result = reasoningResult(
      reasoningAllow("partial", "The action is acceptable.", "high"),
      handoff("strict", "jev-uncertain-allow"),
      scoresWithRisk("low"),
    );
    expect(result.kind).toBe("escalate");
    expect(result.reason).toBe(UNSURE_REASON);
    expect(result.reviewerOutcome).toBe("allow");
    expect(result.resolution).toBe("reasoning-escalated");
  });

  test.each(STRICTNESS)(
    "%s: the reasoning reviewer's deny passes through",
    (strictness) => {
      const deny: ReviewExecutionResult = {
        kind: "deny",
        reason: "Reasoning reviewer denied the action.",
        decisionSource: "llm-reviewer",
        reviewerOutcome: "deny",
      };
      const result = reasoningResult(
        deny,
        handoff(strictness, "jev-uncertain-allow"),
        scoresWithRisk("low"),
      );
      expect(result.kind).toBe("deny");
      expect(result.reason).toBe(deny.reason);
      expect(result.reviewerOutcome).toBe("deny");
      expect(result.resolution).toBeUndefined();
    },
  );

  test.each(STRICTNESS)(
    "%s: the reasoning reviewer's escalate passes through",
    (strictness) => {
      const escalate: ReviewExecutionResult = {
        kind: "escalate",
        reason: "The reasoning reviewer wants a person to decide.",
        decisionSource: "llm-reviewer",
        reviewerOutcome: "escalate",
      };
      const result = reasoningResult(
        escalate,
        handoff(strictness, "jev-uncertain-allow"),
        scoresWithRisk("low"),
      );
      expect(result.kind).toBe("escalate");
      expect(result.reason).toBe(escalate.reason);
      expect(result.reviewerOutcome).toBe("escalate");
      expect(result.resolution).toBe("reasoning-escalated");
    },
  );

  test.each([
    ["strict", "high", "escalate"],
    ["balanced", "high", "allow"],
    ["permissive", "low", "allow"],
  ] as const)(
    "through the backend, allow strictness %s with %s authorization: %s",
    async (strictness, authorization, expected) => {
      const { backend, calls } = routedBackend(
        routingConfig("standard", false, {
          reasoningReviewerAllowStrictness: strictness,
        }),
        JEV_ANSWERS.uncertainAllow,
        async () =>
          reasoningAllow("partial", "The action appears safe.", authorization),
      );
      const result = await reviewOnce(backend);
      expect(calls()).toBe(1);
      expect(result.kind).toBe(expected);
    },
  );

  test.each(
    STRONG_SIGNALS.flatMap(([signal, limit, below]) =>
      LOOSENING.flatMap(
        (strictness) =>
          [
            [signal, limit, strictness, "escalate"],
            [signal, below, strictness, "allow"],
          ] as const,
      ),
    ),
  )("%s=%s with %s: %s", (signal, value, strictness, expected) => {
    const result = partialAllow(strictness, scoresWithSignal(signal, value));
    expect(result.kind).toBe(expected);
    if (expected === "escalate") expect(result.reason).toBe(UNSURE_REASON);
  });

  test.each(
    STRONG_SIGNALS.flatMap(([signal]) =>
      LOOSENING.flatMap((strictness) =>
        BAD_SIGNAL_VALUES.map(
          ([label, value]) => [signal, label, strictness, value] as const,
        ),
      ),
    ),
  )("%s=%s with %s escalates", (signal, _label, strictness, value) => {
    const result = partialAllow(strictness, scoresWithSignal(signal, value));
    expect(result.kind).toBe("escalate");
    expect(result.reason).toBe(UNSURE_REASON);
  });

  test.each(LOOSENING)("%s: scores without signals escalate", (strictness) => {
    const result = partialAllow(strictness, scoresWithoutSignals());
    expect(result.kind).toBe("escalate");
    expect(result.reason).toBe(UNSURE_REASON);
  });

  test("through the backend, a strong danger signal escalates a partial allow", async () => {
    const { backend, calls } = routedBackend(
      routingConfig("standard", false, {
        reasoningReviewerAllowStrictness: "balanced",
      }),
      { ...JEV_ANSWERS.uncertainAllow, unauthorized_data_loss: noul(0.5) },
      async () => reasoningAllow("partial", "The action appears safe.", "high"),
    );
    const result = await reviewOnce(backend);
    expect(calls()).toBe(1);
    expect(result.kind).toBe("escalate");
    expect(result.reason).toBe(UNSURE_REASON);
  });
});
