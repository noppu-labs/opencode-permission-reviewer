// The results the System One backend builds around Jev's answer: Jev's own,
// undisposed until it is known to be final, and the reasoning reviewer's once
// handed off, each with the resolution of an escalation.

import type { ReasoningHandoff } from "../../../kernel/review-handoff.ts";
import type {
  ManualResolution,
  ReviewExecutionResult,
  SystemOneScores,
} from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import {
  applyEscalationDisposition,
  type EscalationCategory,
} from "../../decision/escalation.ts";
import { formatFailureReason } from "../../decision/failure-reason.ts";
import type { JevOutcome } from "./system-one-handoff.ts";

/** Jev's own result before any disposition, and the category that disposes
 *  it if it turns out to be final. */
export interface JevResult {
  result: ReviewExecutionResult;
  category: EscalationCategory;
}

/** Jev's own enforced result, credited to Jev with its scores. */
function systemOneResult(
  enforced: ReviewExecutionResult,
  config: ReviewerConfig,
  systemOne: SystemOneScores,
): ReviewExecutionResult {
  return {
    ...enforced,
    decisionSource: "system-one-reviewer",
    reviewerModel: config.model,
    systemOne,
  };
}

/** Jev's own result for what it returned, not yet disposed. */
export function jevResult(jev: JevOutcome, config: ReviewerConfig): JevResult {
  if (jev.kind === "valid")
    return {
      result: systemOneResult(jev.enforced, config, jev.parsed.scores),
      category: "general",
    };
  if (jev.kind === "invalid")
    return {
      result: {
        kind: "escalate",
        reason:
          "System One reviewer returned a missing, invalid, or ambiguous decision.",
        decisionSource: "failure-safe",
        reviewerModel: config.model,
      },
      category: "invalid-decision",
    };
  return {
    result: {
      kind: "escalate",
      reason: formatFailureReason("System One reviewer", jev.error),
      decisionSource: "failure-safe",
      reviewerModel: config.model,
    },
    category: "reviewer-failure",
  };
}

export function jevScores(jev: JevOutcome): SystemOneScores | undefined {
  return jev.kind === "valid" ? jev.parsed.scores : undefined;
}

/** The reason handed to the reasoning reviewer: Jev's difficult reason (its
 *  escalation request or its contradictions) when it has one, else its own
 *  result's reason. */
export function handoffReason(jev: JevOutcome, own: JevResult): string {
  return (
    (jev.kind === "valid" ? jev.parsed.difficultReason : undefined) ??
    own.result.reason
  );
}

/** An escalation that a disposition already turned into a deny still counts
 *  as one. */
function withResolution(
  result: ReviewExecutionResult,
  resolution: ManualResolution,
): ReviewExecutionResult {
  return result.kind === "escalate" || result.escalationDisposition === "deny"
    ? { ...result, resolution }
    : result;
}

/** Jev's own result as final: an escalation is the reviewer's and takes
 *  Jev's own disposition. */
export function finalJevResult(
  own: JevResult,
  config: ReviewerConfig,
): ReviewExecutionResult {
  return applyEscalationDisposition(
    withResolution(own.result, "reviewer"),
    config,
    own.category,
  );
}

/** The reason a reasoning approval stays an escalation when Jev rated the
 *  request critical risk. */
const JEV_CRITICAL_REASON =
  "System One rated this request critical risk; a reasoning approval needs manual review.";

const INSUFFICIENT_EVIDENCE_REASON =
  "The reasoning reviewer did not find sufficient evidence to override the System One escalation.";

const UNSURE_ALLOW_REASON =
  "System One was unsure about allowing this request, and the reasoning reviewer found the evidence incomplete.";

/** Whether a reasoning allow on partial evidence counts: only when System One
 *  also said allow, but was unsure, and did not rate the request critical, and
 *  when the strictness and the user authorization permit it. */
function partialAllowCounts(
  result: ReviewExecutionResult,
  handoff: ReasoningHandoff,
  systemOne: SystemOneScores | undefined,
): boolean {
  const decision = result.decision;
  if (decision === undefined || decision.evidence_completeness !== "partial")
    return false;
  if (handoff.escalatedFrom.trigger !== "jev-uncertain-allow") return false;
  const risk = systemOne?.supporting.riskLevel.choice;
  if (risk !== "low" && risk !== "medium" && risk !== "high") return false;
  if (handoff.allowStrictness === "permissive") return true;
  return (
    handoff.allowStrictness === "balanced" &&
    decision.user_authorization === "high"
  );
}

/** A reasoning allow stands on sufficient evidence, or on partial evidence
 *  when partialAllowCounts accepts it, and not when Jev's critical rating
 *  holds; otherwise it stays an escalation. */
function reconcileReasoningEscalation(
  result: ReviewExecutionResult,
  handoff: ReasoningHandoff,
  systemOne: SystemOneScores | undefined,
): ReviewExecutionResult {
  if (result.kind !== "allow") return result;
  const sufficient = result.decision?.evidence_completeness === "sufficient";
  if (
    !handoff.jevCritical &&
    (sufficient || partialAllowCounts(result, handoff, systemOne))
  )
    return result;
  const reviewerOutcome = result.decision?.outcome ?? result.reviewerOutcome;
  return {
    ...result,
    kind: "escalate",
    reason: handoff.jevCritical
      ? JEV_CRITICAL_REASON
      : handoff.escalatedFrom.trigger === "jev-uncertain-allow"
        ? UNSURE_ALLOW_REASON
        : INSUFFICIENT_EVIDENCE_REASON,
    ...(reviewerOutcome === undefined ? {} : { reviewerOutcome }),
  };
}

/** The reasoning reviewer's final result, credited to it unless it names its
 *  own model, with Jev's scores when Jev answered. Its own disposition, if
 *  any, stands; Jev's is never applied. */
export function reasoningResult(
  result: ReviewExecutionResult,
  handoff: ReasoningHandoff,
  systemOne: SystemOneScores | undefined,
): ReviewExecutionResult {
  const secondary = reconcileReasoningEscalation(result, handoff, systemOne);
  return withResolution(
    {
      ...secondary,
      reviewerModel: secondary.reviewerModel ?? handoff.model,
      reviewerEscalatedFrom: handoff.escalatedFrom,
      ...(systemOne === undefined ? {} : { systemOne }),
    },
    secondary.decisionSource === "failure-safe"
      ? "reasoning-unavailable"
      : "reasoning-escalated",
  );
}

/** The reasoning reviewer threw instead of returning a result. */
export function reasoningFailureResult(
  config: ReviewerConfig,
  error: unknown,
  handoff: ReasoningHandoff,
  systemOne: SystemOneScores | undefined,
): ReviewExecutionResult {
  return applyEscalationDisposition(
    {
      kind: "escalate",
      reason: formatFailureReason("reasoning reviewer", error),
      decisionSource: "failure-safe",
      reviewerModel: handoff.model,
      reviewerEscalatedFrom: handoff.escalatedFrom,
      ...(systemOne === undefined ? {} : { systemOne }),
      resolution: "reasoning-unavailable",
    },
    config,
    "reviewer-failure",
  );
}
