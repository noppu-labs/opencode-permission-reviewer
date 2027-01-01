// Our own question for a command another plugin asked about: under `strict` or
// `balanced` an escalation of a shell command becomes a `required` question
// that waits for the user. Under `permissive` it stays an ordinary escalation.
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { automationRun } from "./server-automation-run.ts";
import { exactToolInput, nestedShellCommand } from "./server-events.ts";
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
  if (typeof command === "string") return command;
  return nestedShellCommand(server, run.input);
}

function staysOrdinary(server: ServerRuntime, run: ReviewRun): boolean {
  return (
    run.input.action !== "shell" ||
    !server.canAskBrake ||
    server.backend.owns(run.input.sessionID) ||
    automationRun(run) ||
    // An automation created over HTTP or by a plugin has nobody to answer, and
    // OpenCode refuses its question at once.
    (run.input.metadata?.unattended === true &&
      run.input.source === undefined) ||
    // A code automation being created, OpenCode's silent checks for it, and in
    // some cases a Code Mode shell call, such as one of which OpenCode names
    // only "*", ask about "*" with no command known.
    (run.input.resources.includes("*") &&
      knownCommand(server, run) === undefined)
  );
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
    staysOrdinary(server, run)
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
