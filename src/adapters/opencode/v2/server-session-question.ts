// An escalation of a steering request under `strict` or `balanced` becomes the
// plugin's own question, or a refusal where nobody may be asked. Under
// `permissive` it stays an ordinary escalation.
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import {
  deny,
  mayDenyByPolicy,
} from "../../../modules/review/services/deterministic-results.ts";
import { REVIEWER_SESSION_REFUSAL } from "../../../modules/review/services/review-engine.ts";
import {
  automationRun,
  denyForAutomationRun,
} from "./server-automation-run.ts";
import { askOwnQuestion } from "./server-own-question.ts";
import { SESSION_TEXTS } from "./server-question-texts.ts";
import type { ReviewRun } from "./server-state.ts";
import type { ServerRuntime } from "./server-status.ts";
import { steeringOf } from "./session-steering.ts";

export const UNCHECKED_RULES =
  "This request was refused without a question, because your policy rules could not be checked and one of them may deny it.";

export function withSessionQuestion(
  server: ServerRuntime,
  run: ReviewRun,
  result: ReviewExecutionResult,
): ReviewExecutionResult {
  if (
    result.kind !== "escalate" ||
    run.config.sessionSteeringStrictness === "permissive" ||
    steeringOf(run.input) === undefined
  )
    return result;
  if (server.backend.owns(run.input.sessionID))
    return deny(REVIEWER_SESSION_REFUSAL, true);
  if (automationRun(run)) return denyForAutomationRun(run, result);
  // A missing trace means the review ended before the policy rules were checked.
  if (run.envelope?.policyTrace === undefined && mayDenyByPolicy(run.config))
    return deny(UNCHECKED_RULES, false);
  return { ...result, resolution: "session-question" };
}

export function askSessionQuestion(
  server: ServerRuntime,
  run: ReviewRun,
  reason: string,
  pluginMessage: string | undefined,
): Promise<void> {
  return askOwnQuestion(server, run, reason, pluginMessage, SESSION_TEXTS);
}
