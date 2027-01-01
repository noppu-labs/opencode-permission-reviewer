// An escalation of a steering request under `strict` or `balanced` becomes the
// plugin's own question, or a refusal where nobody may be asked. Under
// `permissive` it stays an ordinary escalation.
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import {
  deny,
  mayDenyByPolicy,
  shortened,
} from "../../../modules/review/services/deterministic-results.ts";
import { REVIEWER_SESSION_REFUSAL } from "../../../modules/review/services/review-engine.ts";
import { joinPluginMessage } from "../../../modules/status/services/ui-status-extras.ts";
import {
  automationRun,
  denyForAutomationRun,
} from "./server-automation-run.ts";
import { openQuestion } from "./server-own-question.ts";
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
  const { input } = run;
  return openQuestion(
    server,
    run,
    joinPluginMessage(shortened(reason), pluginMessage),
    { texts: SESSION_TEXTS, resources: input.resources },
    async (question) => {
      await server.ctx.permission.assert({
        sessionID: input.sessionID,
        ...(input.agent === undefined ? {} : { agent: input.agent }),
        action: input.action,
        resources: [...input.resources],
        metadata: {
          ...(input.metadata ?? {}),
          required: true,
          sessionQuestion: question.id,
        },
        ...(input.source === undefined ? {} : { source: input.source }),
      });
    },
  );
}
