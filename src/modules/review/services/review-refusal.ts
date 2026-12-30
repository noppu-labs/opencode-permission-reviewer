import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { applyEscalationDisposition } from "../../decision/escalation.ts";

/** The failure-safe escalation for a model whose window is too small to review. */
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
