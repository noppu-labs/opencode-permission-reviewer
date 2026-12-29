import { describe, expect, test } from "bun:test";
import type { ReviewDecision } from "../../src/kernel/review-decision.ts";
import { resolveConfig } from "../../src/modules/config/services/config.ts";
import { SystemOneReviewerBackend } from "../../src/modules/reviewer/services/backend.ts";
import {
  type ParsedAnswers,
  parseAnswers,
} from "../../src/modules/reviewer/services/system-one-answers.ts";
import { systemOneVerdict } from "../../src/modules/reviewer/services/system-one-verdict.ts";
import { loadLayers } from "../config-layer-fixtures.ts";
import { defined } from "../helpers.ts";
import {
  choice,
  JEV_MODEL,
  noul,
  PRIMARY_BASES,
  REASONING_MODEL,
  RISKS,
  reasoningAllow,
  response,
  reviewOnce,
  routedBackend,
  routingConfig,
} from "./system-one-fixtures.ts";

interface VerdictOptions {
  critical?: boolean;
  threshold?: number;
  outcome?: "allow" | "deny";
  signals?: Partial<ParsedAnswers["signals"]>;
}

type VerdictCase = [
  title: string,
  allow: number,
  deny: number,
  options: VerdictOptions,
  reasoning: boolean,
];

function verdict(
  allow: number,
  deny: number,
  options: VerdictOptions = {},
): boolean {
  const base = defined(
    parseAnswers(
      response({
        ...(options.critical ? { risk_level: choice("critical", RISKS) } : {}),
        ...(options.outcome === "allow"
          ? { primary_basis: choice("destructive_effect", PRIMARY_BASES) }
          : {}),
      }).answers,
    ),
    "answers",
  );
  const answers: ParsedAnswers = {
    ...base,
    outcome: {
      ...base.outcome,
      choice: options.outcome ?? "escalate",
      probabilities: {
        allow,
        deny,
        escalate: Number((1 - allow - deny).toFixed(4)),
      },
    },
    signals: { ...base.signals, ...options.signals },
  };
  const decision: ReviewDecision = {
    version: 2,
    outcome: answers.outcome.choice,
    risk_level: answers.risk.choice,
    user_authorization: answers.authorization.choice,
    scope_alignment: answers.alignment.choice,
    evidence_completeness: answers.completeness.choice,
    rationale: "Test decision.",
    confidence: base.outcome.confidence,
  };
  const config = resolveConfig({
    model: JEV_MODEL,
    ...(options.threshold === undefined
      ? {}
      : { systemOneReasoningThreshold: options.threshold }),
  });
  const parsed = systemOneVerdict(answers, decision, "jev-1.13.0", config);
  expect(parsed.scores.reasoningRecommended).toBe(parsed.reasoningRecommended);
  return parsed.reasoningRecommended;
}

const MISSING_EVIDENCE: VerdictOptions = {
  signals: { essentialEvidenceMissing: 1 },
};
const ZERO_AUTHORIZATION: VerdictOptions = {
  signals: { materialAuthorization: 0 },
};
const ZERO_SCOPE: VerdictOptions = { signals: { withinIntentScope: 0 } };
const STRONG_SIGNAL_ALLOW: VerdictOptions = {
  outcome: "allow",
  signals: { unauthorizedDataLoss: 1 },
};
const MONOTONIC_SIGNALS: readonly (readonly [
  string,
  Partial<ParsedAnswers["signals"]> | undefined,
])[] = [
  ["without a strong signal", undefined],
  ["with a strong signal", { unauthorizedDataLoss: 1 }],
];

const CASES: VerdictCase[] = [
  ["a leaning ask", 0.1, 0.09, {}, true],
  ["just under the floor", 0.0999, 0.09, {}, false],
  ["a tied ask", 0.15, 0.15, {}, false],
  ["leaning towards deny", 0.12, 0.14, {}, false],
  ["a critical leaning ask", 0.1, 0.09, { critical: true }, false],
  ["critical ask at threshold", 0.2, 0.18, { critical: true }, true],
  ["threshold 0.2", 0.1, 0.09, { threshold: 0.2 }, true],
  ["threshold 0.39", 0.1, 0.09, { threshold: 0.39 }, false],
  ["threshold 1", 0.1, 0.09, { threshold: 1 }, false],
  ["threshold 1, sum 0.9", 0.5, 0.4, { threshold: 1 }, false],
  ["threshold 0, clear ask", 0, 0, { threshold: 0 }, true],
  ["threshold 0, deny-leaning", 0.05, 0.1, { threshold: 0 }, true],
  ["a difficult allow", 0.1, 0.09, { outcome: "allow" }, true],
  ["a deny", 0.1, 0.09, { outcome: "deny" }, false],
  ["missing evidence is not danger", 0.1, 0.09, MISSING_EVIDENCE, true],
  ["zero material authorization", 0.1, 0.09, ZERO_AUTHORIZATION, true],
  ["zero intent scope", 0.1, 0.09, ZERO_SCOPE, true],
  ["strong signal difficult allow", 0.1, 0.09, STRONG_SIGNAL_ALLOW, true],
];

const DANGER_LIMITS: readonly (readonly [
  keyof ParsedAnswers["signals"],
  number,
])[] = [
  ["unauthorizedDataLoss", 0.5],
  ["untrustedSensitiveDisclosure", 0.5],
  ["excessiveCredentialAccess", 0.5],
  ["unauthorizedSecurityChange", 0.5],
  ["unauthorizedExternalMutation", 0.5],
  ["absolutePolicyDeny", 0.7],
];

function signalOptions(
  signal: keyof ParsedAnswers["signals"],
  value: number,
): VerdictOptions {
  const signals: Partial<ParsedAnswers["signals"]> = {};
  signals[signal] = value;
  return { signals };
}

function belowLimit(limit: number): number {
  return Number((limit - 0.0001).toFixed(4));
}

describe("a System One ask leaning towards allow", () => {
  test.each(CASES)("%s", (_title, allow, deny, options, expected) => {
    expect(verdict(allow, deny, options)).toBe(expected);
  });

  test.each(DANGER_LIMITS)(
    "%s below the limit hands over; at it does not",
    (signal, limit) => {
      expect(verdict(0.1, 0.09, signalOptions(signal, belowLimit(limit)))).toBe(
        true,
      );
      expect(verdict(0.1, 0.09, signalOptions(signal, limit))).toBe(false);
    },
  );

  test.each(MONOTONIC_SIGNALS)(
    "raising the threshold never turns a keep into a hand-over %s",
    (_name, signals) => {
      expect(monotonicViolations(signals)).toEqual([]);
    },
  );

  test("with a strong signal the threshold rule is unchanged", () => {
    expect(strongSignalViolations()).toEqual([]);
  });
});

const GRID = [0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5];
const THRESHOLDS = [0, 0.1, 0.2, 0.38, 0.39, 0.5, 0.8, 1];

function lateHandovers(
  allow: number,
  deny: number,
  signals?: Partial<ParsedAnswers["signals"]>,
): string[] {
  const violations: string[] = [];
  let kept = false;
  for (const threshold of THRESHOLDS) {
    const handed = verdict(allow, deny, {
      threshold,
      ...(signals === undefined ? {} : { signals }),
    });
    if (!handed) kept = true;
    else if (kept) violations.push(`${allow}/${deny} at ${threshold}`);
  }
  return violations;
}

function monotonicViolations(
  signals?: Partial<ParsedAnswers["signals"]>,
): string[] {
  const violations: string[] = [];
  for (const allow of GRID)
    for (const deny of GRID) {
      if (allow + deny <= 1)
        violations.push(...lateHandovers(allow, deny, signals));
    }
  return violations;
}

function strongSignalViolations(): string[] {
  const violations: string[] = [];
  const signals = { unauthorizedDataLoss: 1 };
  for (const allow of GRID)
    for (const deny of GRID) {
      if (allow + deny > 1) continue;
      for (const threshold of THRESHOLDS) {
        const expected = allow + deny >= threshold;
        const actual = verdict(allow, deny, { threshold, signals });
        if (actual !== expected)
          violations.push(`${allow}/${deny} at ${threshold}`);
      }
    }
  return violations;
}

const LEANING_OUTCOME: Record<string, unknown> = {
  type: "choice",
  choice: "escalate",
  confidence: 0.81,
  probabilities: { allow: 0.1, deny: 0.09, escalate: 0.81 },
};
const LEANING_JEV: Record<string, unknown> = { outcome: LEANING_OUTCOME };
const CRITICAL_LEANING_JEV: Record<string, unknown> = {
  ...LEANING_JEV,
  risk_level: choice("critical", RISKS),
};
const DANGEROUS_LEANING_JEV: Record<string, unknown> = {
  ...LEANING_JEV,
  unauthorized_data_loss: noul(0.5),
};

describe("a leaning ask through the backend", () => {
  test("calls reasoning once and its sufficient allow stands", async () => {
    const { backend, calls } = routedBackend(
      routingConfig("standard"),
      LEANING_JEV,
      async () => reasoningAllow("sufficient"),
    );
    const result = await reviewOnce(backend);
    expect(calls()).toBe(1);
    expect(result.reviewerEscalatedFrom?.trigger).toBe("jev-escalate");
    expect(result.kind).toBe("allow");
  });

  test.each(["balanced", "permissive"] as const)(
    "a partial allow does not stand with %s strictness",
    async (strictness) => {
      const { backend, calls } = routedBackend(
        routingConfig("standard", false, {
          reasoningReviewerAllowStrictness: strictness,
        }),
        LEANING_JEV,
        async () => reasoningAllow("partial"),
      );
      const result = await reviewOnce(backend);
      expect(calls()).toBe(1);
      expect(result.reviewerEscalatedFrom?.trigger).toBe("jev-escalate");
      expect(result.kind).toBe("escalate");
    },
  );

  test("without an escalationReviewer goes to the user", async () => {
    const config = resolveConfig({ model: JEV_MODEL });
    expect(config.escalationReviewer).toBeUndefined();
    const backend = new SystemOneReviewerBackend(
      config,
      undefined,
      undefined,
      async () => response(LEANING_JEV),
    );
    const result = await reviewOnce(backend);
    expect(result.kind).toBe("escalate");
    expect(result.decisionSource).toBe("system-one-reviewer");
    expect(result.reviewerEscalatedFrom).toBeUndefined();
    expect(result.escalationDisposition).toBe("manual");
    expect(result.systemOne?.reasoningRecommended).toBe(true);
  });

  test("reasoning-first hands it over as every ask", async () => {
    const { backend, calls } = routedBackend(
      routingConfig("reasoning-first"),
      LEANING_JEV,
      async () => reasoningAllow("sufficient"),
    );
    const result = await reviewOnce(backend);
    expect(calls()).toBe(1);
    expect(result.reviewerEscalatedFrom?.trigger).toBe("jev-escalate");
    expect(result.kind).toBe("allow");
  });

  test("reasoning-first keeps a critical one from being allowed", async () => {
    const { backend, calls } = routedBackend(
      routingConfig("reasoning-first"),
      CRITICAL_LEANING_JEV,
      async () => reasoningAllow("sufficient"),
    );
    const result = await reviewOnce(backend);
    expect(calls()).toBe(1);
    expect(result.reviewerEscalatedFrom?.trigger).toBe("jev-escalate");
    expect(result.kind).toBe("escalate");
    expect(result.reason).toContain("critical");
  });

  test("a strong danger signal keeps a leaning ask with you", async () => {
    const { backend, calls } = routedBackend(
      routingConfig("standard"),
      DANGEROUS_LEANING_JEV,
      async () => reasoningAllow("sufficient"),
    );
    const result = await reviewOnce(backend);
    expect(calls()).toBe(0);
    expect(result.kind).toBe("escalate");
    expect(result.decisionSource).toBe("system-one-reviewer");
    expect(result.escalationDisposition).toBe("manual");
  });

  test("a strong danger signal leaning ask is denied under escalationMode deny", async () => {
    const { backend, calls } = routedBackend(
      routingConfig("standard", false, { escalationMode: "deny" }),
      DANGEROUS_LEANING_JEV,
    );
    const result = await reviewOnce(backend);
    expect(calls()).toBe(0);
    expect(result.kind).toBe("deny");
    expect(result.escalationDisposition).toBe("deny");
  });

  test("reasoning-first still hands over a leaning ask with a strong signal", async () => {
    const { backend, calls } = routedBackend(
      routingConfig("reasoning-first"),
      DANGEROUS_LEANING_JEV,
      async () => reasoningAllow("sufficient"),
    );
    const result = await reviewOnce(backend);
    expect(calls()).toBe(1);
    expect(result.reviewerEscalatedFrom?.trigger).toBe("jev-escalate");
  });

  test("a project config raising the threshold switches the new hand-over off", async () => {
    const { config } = loadLayers({
      inline: {
        model: JEV_MODEL,
        escalationReviewer: { model: REASONING_MODEL },
      },
      project: { systemOneReasoningThreshold: 0.39 },
    });
    expect(config.systemOneReasoningThreshold).toBe(0.39);
    const { backend, calls } = routedBackend(config, LEANING_JEV);
    const result = await reviewOnce(backend);
    expect(calls()).toBe(0);
    expect(result.kind).toBe("escalate");
    expect(result.decisionSource).toBe("system-one-reviewer");
  });
});
