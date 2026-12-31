// The plugin's own questions on V2, the emergency brake's and a session
// change's, are not the host's prompt: a client may answer that one by itself,
// and it offers to allow the program for good. Each is marked `required` and
// saves nothing, and only the user's yes to it, seen on the host event stream,
// allows the request.
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import { reviewedCommand } from "../../../modules/analysis/reviewed-command.ts";
import {
  type BrakeQuestion,
  questionSubject,
} from "./server-brake-registry.ts";
import { hostShowsCommand } from "./server-brake-shown-call.ts";
import {
  openQuestion,
  QUESTION_MS,
  refusedByHostRules,
} from "./server-own-question.ts";
import { BRAKE_TEXTS } from "./server-question-texts.ts";
import { changedActionReason } from "./server-review-outcome.ts";
import type { ReviewRun } from "./server-state.ts";
import type { ServerRuntime } from "./server-status.ts";

export const BRAKE_QUESTION_MS: number = QUESTION_MS;
export const PARTIAL_COMMAND =
  "OpenCode gave only parts of this command, so more may run than is shown.";

function judgedCommand({ input, normalized }: ReviewRun): string {
  return normalized
    ? reviewedCommand(normalized.request)
    : input.resources.join("\n");
}

/** Asks about the action in `run`, which the review has left refused, and
 *  settles `run.input.effect` and `message`. The question is registered before
 *  this returns, so that no cancellation can fall between the review and it.
 *  Never throws. */
export function askBrakeQuestion(
  server: ServerRuntime,
  run: ReviewRun,
  reason: string,
): Promise<void> {
  const command = judgedCommand(run);
  return openQuestion(
    server,
    run,
    reason,
    { texts: BRAKE_TEXTS, resources: [command] },
    (question) => raiseQuestion(server, run, question, command),
  );
}

/** Asks with the whole command first. The host checks its own rules against each
 *  resource and may refuse the whole although it asks about the parts; the
 *  second form then has the parts of the request. */
async function raiseQuestion(
  server: ServerRuntime,
  run: ReviewRun,
  question: BrakeQuestion,
  command: string,
): Promise<void> {
  const { input } = run;
  try {
    await raise(server, input, command, question.id);
  } catch (error) {
    if (!refusedByHostRules(question, error)) throw error;
    if (!(await hostShowsCommand(server, input, command))) throw error;
    if (
      input.source === undefined ||
      question.state !== "open" ||
      server.disposed ||
      changedActionReason(server, run) !== undefined ||
      // The prompt shows the tool call, so the request must be about the same command.
      input.resources.length === 0 ||
      !input.resources.every((item) => item !== "" && command.includes(item))
    )
      throw error;
    question.subject = questionSubject(input);
    await raise(server, input, command, question.id, input.source.id);
  }
}

/** The terminal shows the command of the tool call that the source names, and
 *  the resources when there is none; an editor over ACP without that call shows
 *  the metadata. With `shownCallID` the question has the request's own form. The
 *  message ID ties the question to its step, whose open requests the host closes
 *  together on a no. */
async function raise(
  server: ServerRuntime,
  { sessionID, agent, action, source, resources }: PermissionEvaluation,
  command: string,
  brakeQuestion: string,
  shownCallID?: string,
): Promise<void> {
  await server.ctx.permission.assert({
    sessionID,
    ...(agent === undefined ? {} : { agent }),
    action,
    resources: shownCallID ? [...resources] : [command],
    metadata: {
      required: true,
      brakeQuestion,
      command,
      // The desktop app shows the resources and `metadata.input`, never the tool call.
      ...(shownCallID ? { input: { command } } : {}),
    },
    ...(source?.messageID
      ? { source: { ...source, id: shownCallID ?? brakeQuestion } }
      : {}),
  });
}
