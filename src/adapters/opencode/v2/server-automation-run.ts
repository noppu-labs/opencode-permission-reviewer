// Which requests nobody watches, and what a failed review means for the run of
// a code automation.

import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import { applyEscalationDisposition } from "../../../modules/decision/escalation.ts";
import type { ReviewRun } from "./server-state.ts";

/** The tool calls of a code automation's run belong to no message. OpenCode
 *  gives them the ID `msg_<automation ID>_<run>`; in the ID of a model's
 *  message a hexadecimal time follows the `msg_`. */
const AUTOMATION_MESSAGE = /^msg_aut_/;

export function automationRun({ input }: ReviewRun): boolean {
  return AUTOMATION_MESSAGE.test(input.source?.messageID ?? "");
}

/** Whether nobody watches: the request creates an automation and stands for
 *  its later runs, or it comes from the run of a code automation. */
export function isUnattended(run: ReviewRun): boolean {
  return run.input.metadata?.unattended === true || automationRun(run);
}

/** The escalation as a denial, because nobody can answer in the run of a code
 *  automation. */
export function denyForAutomationRun(
  run: ReviewRun,
  result: ReviewExecutionResult,
): ReviewExecutionResult {
  return applyEscalationDisposition(
    {
      ...result,
      reason: `${result.reason} Denied because nobody can answer in the run of a code automation.`,
    },
    { ...run.config, escalationMode: "deny" },
    "general",
  );
}

/** A code automation's run has nobody to answer a question, so a review that
 *  ended without a decision is denied there whatever the configured policy. */
export function denyFailedAutomationReview(
  run: ReviewRun,
  result: ReviewExecutionResult,
): ReviewExecutionResult {
  if (
    !automationRun(run) ||
    result.kind !== "escalate" ||
    result.decisionSource !== "failure-safe" ||
    result.decision !== undefined
  )
    return result;
  return denyForAutomationRun(run, result);
}
