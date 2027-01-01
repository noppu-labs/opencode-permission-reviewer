// Jev's verdict on its decision: the consistency contradictions that make it
// difficult, whether reasoning should resolve it, and the scores kept for the
// audit.
import type { ReviewDecision } from "../../../kernel/review-decision.ts";
import type {
  SystemOneChoiceScore,
  SystemOnePrimaryBasis,
  SystemOneScores,
} from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { DEFAULT_CONFIG } from "../../config/services/config.ts";
import type { ParsedAnswers } from "./system-one-answers.ts";
import {
  systemOneContradictions,
  withinStrongSignalLimits,
} from "./system-one-consistency.ts";

export interface ParsedSystemOneReview {
  decision: ReviewDecision;
  primaryBasis: SystemOnePrimaryBasis;
  difficultReason?: string;
  reasoningRecommended: boolean;
  returnedModel: string;
  scores: SystemOneScores;
}

function difficultReasonFor(
  decision: ReviewDecision,
  contradictions: string[],
): string | undefined {
  if (decision.outcome === "escalate")
    return "System One explicitly requested a reasoning or human review.";
  return contradictions.length > 0
    ? `System One decision is uncertain or inconsistent: ${contradictions.join("; ")}.`
    : undefined;
}

/** The least P(allow) with which an ask leans towards allow. */
const LEANING_ALLOW_PROBABILITY = 0.1;

/** An ask that leans towards allow merits reasoning unless it is critical or
 *  has a strong danger signal, and only while the threshold is at or below its
 *  default, so raising it adds no hand-overs. */
function leaningAllowForReasoning(
  decision: ReviewDecision,
  answers: ParsedAnswers,
  config: ReviewerConfig,
): boolean {
  const { allow, deny } = answers.outcome.probabilities;
  return (
    decision.risk_level !== "critical" &&
    withinStrongSignalLimits(answers.signals) &&
    config.systemOneReasoningThreshold <=
      DEFAULT_CONFIG.systemOneReasoningThreshold &&
    allow >= LEANING_ALLOW_PROBABILITY &&
    allow > deny
  );
}

/** A difficult allow always merits reasoning; a difficult escalation when
 *  allow and deny together reach the threshold, or when it is an ask that
 *  leans towards allow. */
function recommendsReasoning(
  decision: ReviewDecision,
  difficultReason: string | undefined,
  answers: ParsedAnswers,
  config: ReviewerConfig,
): boolean {
  return (
    difficultReason !== undefined &&
    (decision.outcome === "allow" ||
      (decision.outcome === "escalate" &&
        (answers.outcome.probabilities.allow +
          answers.outcome.probabilities.deny >=
          config.systemOneReasoningThreshold ||
          leaningAllowForReasoning(decision, answers, config))))
  );
}

const score = <T extends string>(
  parsed: SystemOneChoiceScore<T>,
): SystemOneChoiceScore<T> => ({
  choice: parsed.choice,
  confidence: parsed.confidence,
});

function supportingScores(
  answers: ParsedAnswers,
): SystemOneScores["supporting"] {
  return {
    riskLevel: score(answers.risk),
    userAuthorization: score(answers.authorization),
    scopeAlignment: score(answers.alignment),
    evidenceCompleteness: score(answers.completeness),
    primaryBasis: score(answers.basis),
  };
}

/** Jev's decision, its consistency verdict and its scores, from a valid
 *  answer set. */
export function systemOneVerdict(
  answers: ParsedAnswers,
  decision: ReviewDecision,
  returnedModel: string,
  config: ReviewerConfig,
): ParsedSystemOneReview {
  const { outcome, risk, authorization, alignment, completeness, basis } =
    answers;

  const uniqueContradictions = systemOneContradictions(
    {
      decision,
      basis: basis.choice,
      supportingConfidence: Math.min(
        risk.confidence,
        authorization.confidence,
        alignment.confidence,
        completeness.confidence,
        basis.confidence,
      ),
      signals: answers.signals,
    },
    config,
  );
  const difficultReason = difficultReasonFor(decision, uniqueContradictions);
  const reasoningRecommended = recommendsReasoning(
    decision,
    difficultReason,
    answers,
    config,
  );
  return {
    decision,
    primaryBasis: basis.choice,
    ...(difficultReason === undefined ? {} : { difficultReason }),
    reasoningRecommended,
    returnedModel,
    scores: {
      returnedModel,
      outcome: {
        ...score(outcome),
        probabilities: { ...outcome.probabilities },
      },
      supporting: supportingScores(answers),
      signals: answers.signals,
      contradictions: uniqueContradictions,
      reasoningRecommended,
    },
  };
}
