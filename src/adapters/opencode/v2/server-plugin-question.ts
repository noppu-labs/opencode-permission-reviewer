// Our own question for a command another plugin asked about: under `strict` or
// `balanced` an escalation of a shell command becomes a `required` question
// that waits for the user. Under `permissive` it stays an ordinary escalation.
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import { mayDenyByPolicy } from "../../../modules/review/services/deterministic-results.ts";
import { automationRun } from "./server-automation-run.ts";
import { askOwnQuestion } from "./server-own-question.ts";
import { PLUGIN_TEXTS } from "./server-question-texts.ts";
import type { ReviewRun } from "./server-state.ts";
import type { ServerRuntime } from "./server-status.ts";

/** A result that is already final, or is the brake's question. */
function keepsResult(result: ReviewExecutionResult): boolean {
  return (
    result.kind !== "escalate" ||
    result.decisionSource === "manual-superseded" ||
    result.resolution === "brake-question"
  );
}

/** A request that stays an ordinary question: another action, a host that
 *  cannot ask, a reviewer session, a code automation's run, or a silent check. */
function staysOrdinary(server: ServerRuntime, run: ReviewRun): boolean {
  return (
    run.input.action !== "shell" ||
    !server.canAskBrake ||
    server.backend.owns(run.input.sessionID) ||
    automationRun(run) ||
    // OpenCode also runs the hook for silent checks, for `shell` only when an
    // agent creates a code automation, and those ask about `*`; a real command
    // that is just `*` stays an ordinary question too.
    run.input.resources.includes("*")
  );
}

/** Whether the review ended before the policy rules were checked and one of
 *  them may deny the command. */
function uncheckedPolicy(run: ReviewRun): boolean {
  return run.envelope?.policyTrace === undefined && mayDenyByPolicy(run.config);
}

export function asOwnPluginQuestion(
  server: ServerRuntime,
  run: ReviewRun,
  result: ReviewExecutionResult,
): ReviewExecutionResult {
  if (
    keepsResult(result) ||
    run.pluginQuestion === undefined ||
    run.config.otherPluginAskStrictness === "permissive" ||
    staysOrdinary(server, run) ||
    uncheckedPolicy(run)
  )
    return result;
  return { ...result, resolution: "plugin-question" };
}

export function askPluginQuestion(
  server: ServerRuntime,
  run: ReviewRun,
  reason: string,
  pluginMessage: string | undefined,
): Promise<void> {
  return askOwnQuestion(server, run, reason, pluginMessage, PLUGIN_TEXTS);
}
