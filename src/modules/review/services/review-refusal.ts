import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { applyEscalationDisposition } from "../../decision/escalation.ts";

/** The failure-safe escalation when no model may be called: the request does not
 *  fit the window, or the session's model is not known, not available or a
 *  System One model. */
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
