// The plugin's own questions, the emergency brake's, a session change's and
// another plugin's: which results end in one, and the effect the hook returns.

import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewRun } from "./server-state.ts";

export function isBrakeQuestion(result: ReviewExecutionResult): boolean {
  return result.kind === "escalate" && result.resolution === "brake-question";
}

export function isSessionQuestion(result: ReviewExecutionResult): boolean {
  return result.kind === "escalate" && result.resolution === "session-question";
}

export function isPluginQuestion(result: ReviewExecutionResult): boolean {
  return result.kind === "escalate" && result.resolution === "plugin-question";
}

/** The plugin's own question counts as a refusal until the user has said yes. */
export function hostEffect(
  result: ReviewExecutionResult,
): ReviewRun["input"]["effect"] {
  if (result.kind === "allow") return "allow";
  return result.kind === "deny" ||
    isBrakeQuestion(result) ||
    isSessionQuestion(result) ||
    isPluginQuestion(result)
    ? "deny"
    : "ask";
}
