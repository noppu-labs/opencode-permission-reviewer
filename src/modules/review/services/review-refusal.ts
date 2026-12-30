import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { applyEscalationDisposition } from "../../decision/escalation.ts";

/** The failure-safe escalation when the model must not be called, because its
 *  window is too small or the request does not fit it. */
export function refusalEscalation(
  refusal: string,
  config: ReviewerConfig,
): ReviewExecutionResult {
  return applyEscalationDisposition(
    { kind: "escalate", reason: refusal, decisionSource: "failure-safe" },
    config,
    "reviewer-failure",
  );
}
