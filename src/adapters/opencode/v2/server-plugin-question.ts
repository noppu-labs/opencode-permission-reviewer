// Our own question for a command another plugin asked about: under `strict` or
// `balanced` an escalation of a shell command becomes a `required` question
// that waits for the user. Under `permissive` it stays an ordinary escalation.
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import { mayDenyByPolicy } from "../../../modules/review/services/deterministic-results.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { automationRun } from "./server-automation-run.ts";
import { exactToolInput } from "./server-events.ts";
import { askOwnQuestion } from "./server-own-question.ts";
import { PLUGIN_TEXTS } from "./server-question-texts.ts";
import type { ReviewRun } from "./server-state.ts";
import type { ServerRuntime } from "./server-status.ts";
import { shellCodeCommand } from "./shell-code-payload.ts";

/** A result that is already final, or is the brake's question. */
function keepsResult(result: ReviewExecutionResult): boolean {
  return (
    result.kind !== "escalate" ||
    result.decisionSource === "manual-superseded" ||
    result.resolution === "brake-question"
  );
}

/** The command a request names, from its exact tool input or its metadata. */
function knownCommand(
  server: ServerRuntime,
  run: ReviewRun,
): string | undefined {
  const exact = exactToolInput(server, run.input);
  if (isRecord(exact)) {
    if (typeof exact.command === "string") return exact.command;
    const code = shellCodeCommand(run.input.action, exact);
    if (code !== undefined) return code;
  }
  const command = run.input.metadata?.command;
  return typeof command === "string" ? command : undefined;
}

/** A request that stays an ordinary question: another action, a host that
 *  cannot ask, a reviewer session, a code automation's run, or a silent check. */
function staysOrdinary(server: ServerRuntime, run: ReviewRun): boolean {
  return (
    run.input.action !== "shell" ||
    !server.canAskBrake ||
    server.backend.owns(run.input.sessionID) ||
    automationRun(run) ||
    // Silent checks ask about `*` and name no command.
    (run.input.resources.includes("*") &&
      knownCommand(server, run) === undefined)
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
