// The audit record's fields taken from the review result: the escalation
// hand-off, System One's scores, the reviewer outcome and decision, and the
// reviewer session; and the resolved config's warnings.

import type { ReviewExecutionResult } from "../../../../kernel/review-result.ts";
import {
  type ReviewerConfig,
  SESSION_MODEL,
} from "../../../../kernel/reviewer-config.ts";
import type { ReviewAuditRecord } from "../../../audit/models/audit-record.ts";
import { noModelReason } from "../../../config/services/startup-reasons.ts";

export function reviewerModelField(
  result: Pick<ReviewExecutionResult, "reviewerModel">,
  config: Pick<ReviewerConfig, "model" | "configDegraded">,
): Pick<ReviewAuditRecord, "reviewerModel"> {
  if (result.reviewerModel !== undefined)
    return { reviewerModel: result.reviewerModel };
  return noModelReason(config) === undefined && config.model !== SESSION_MODEL
    ? { reviewerModel: config.model }
    : {};
}

export function escalationFields(
  result: ReviewExecutionResult,
): Pick<ReviewAuditRecord, "reviewerEscalatedFrom" | "systemOne"> {
  return {
    ...(result.reviewerEscalatedFrom === undefined
      ? {}
      : { reviewerEscalatedFrom: result.reviewerEscalatedFrom }),
    ...(result.systemOne === undefined ? {} : { systemOne: result.systemOne }),
  };
}

function isDeterministicDenial(result: ReviewExecutionResult): boolean {
  // deny() builds a decision for its fields, though no reviewer answered.
  return (
    result.escalationDisposition === undefined &&
    (result.decisionSource === "emergency-brake" ||
      result.decisionSource === "deterministic-policy")
  );
}

export function reviewerRatingFields(
  result: ReviewExecutionResult,
): Pick<ReviewAuditRecord, "reviewerEvidence" | "reviewerRationale"> {
  const decision = result.decision;
  if (decision === undefined) return {};
  if (isDeterministicDenial(result)) return {};
  // System One's rationale is a fixed sentence that its scores already carry.
  const systemOneOwn =
    result.systemOne !== undefined &&
    result.reviewerEscalatedFrom === undefined;
  const keepRationale =
    !systemOneOwn && !result.reason.startsWith(decision.rationale);
  return {
    reviewerEvidence: decision.evidence_completeness,
    ...(keepRationale ? { reviewerRationale: decision.rationale } : {}),
  };
}

export function outcomeFields(
  result: ReviewExecutionResult,
): Pick<
  ReviewAuditRecord,
  | "reviewerOutcome"
  | "escalationDisposition"
  | "resolution"
  | "riskLevel"
  | "userAuthorization"
  | "scopeAlignment"
  | "confidence"
  | "reviewerEvidence"
  | "reviewerRationale"
  | "reviewerSessionID"
> {
  const decision = result.decision;
  return {
    ...(result.reviewerOutcome === undefined
      ? {}
      : { reviewerOutcome: result.reviewerOutcome }),
    ...(result.escalationDisposition === undefined
      ? {}
      : { escalationDisposition: result.escalationDisposition }),
    ...(result.resolution === undefined
      ? {}
      : { resolution: result.resolution }),
    ...(decision === undefined
      ? {}
      : {
          riskLevel: decision.risk_level,
          userAuthorization: decision.user_authorization,
          scopeAlignment: decision.scope_alignment,
          confidence: decision.confidence,
        }),
    ...reviewerRatingFields(result),
    ...(result.reviewSessionID === undefined
      ? {}
      : { reviewerSessionID: result.reviewSessionID }),
  };
}

/** The resolved config's warnings, only when there are any. */
export function configWarningsField(
  config: Pick<ReviewerConfig, "configWarnings">,
): Pick<ReviewAuditRecord, "configWarnings"> {
  const warnings = config.configWarnings;
  return warnings === undefined || warnings.length === 0
    ? {}
    : { configWarnings: warnings };
}
