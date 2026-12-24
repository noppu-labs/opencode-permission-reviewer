// The emergency brake's own question on V2. The host's prompt is not used for
// it: a client may answer that one by itself, and it offers to allow the
// program for good. This question is marked `required` and saves nothing, and
// only the user's yes to it, seen on the host event stream, allows the command.
import { randomUUID } from "node:crypto";
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import { reviewedCommand } from "../../../modules/analysis/reviewed-command.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { closeBrakeQuestion, startTimer } from "./server-brake-events.ts";
import {
  type BrakeAnswer,
  type BrakeQuestion,
  endQuestion,
  questionSubject,
} from "./server-brake-registry.ts";
import { changedActionReason } from "./server-review-outcome.ts";
import type { ReviewRun } from "./server-state.ts";
import type { ServerRuntime } from "./server-status.ts";

export const BRAKE_QUESTION_MS = 30 * 60_000;
/** `assert` can resolve before its reply arrives on the event stream. */
const REPLY_WAIT_MS = 2000;
const NOT_APPROVED =
  "This command was not approved. Do not try it in another form.";
const UNANSWERED =
  "Nobody answered the question about this command within 30 minutes.";

/** The whole command the brake judged in `run`. */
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
  const { input } = run;
  let answer!: (answer: BrakeAnswer) => void;
  const answered = new Promise<BrakeAnswer>((resolve) => {
    answer = resolve;
  });
  const command = judgedCommand(run);
  const question: BrakeQuestion = {
    id: randomUUID(),
    sessionID: input.sessionID,
    reason,
    subject: questionSubject({ ...input, resources: [command] }),
    state: "open",
    approved: false,
    returned: false,
    answer,
  };
  server.brakeQuestions.set(question.id, question);
  question.work = settle(server, run, question, command, answered);
  return question.work;
}

async function settle(
  server: ServerRuntime,
  run: ReviewRun,
  question: BrakeQuestion,
  command: string,
  answered: Promise<BrakeAnswer>,
): Promise<void> {
  const { input } = run;
  const timers = [
    startTimer(server, BRAKE_QUESTION_MS, () =>
      closeBrakeQuestion(server, question, UNANSWERED),
    ),
  ];
  raise(server, input, command, question.id).then(
    () => {
      question.returned = true;
      if (question.approved) endQuestion(server, question, { approved: true });
      else if (question.state === "open")
        timers.push(
          startTimer(server, REPLY_WAIT_MS, () =>
            endQuestion(server, question, {
              approved: false,
              message: NOT_APPROVED,
            }),
          ),
        );
    },
    (error: unknown) => {
      question.returned = true;
      endQuestion(server, question, {
        approved: false,
        message: rejectionMessage(error),
      });
    },
  );
  const answer = await answered;
  for (const stop of timers) stop();
  const refusal = answer.approved
    ? changedActionReason(server, run)
    : answer.message;
  if (refusal !== undefined) {
    input.message = refusal;
    return;
  }
  delete input.message;
  input.effect = "allow";
}

/** The host's prompt shows the request's own command: the terminal takes it from
 *  the resources, an editor over ACP from the metadata. The message ID ties the
 *  question to its step, whose open requests the host closes together on a no;
 *  the call ID is the question's own. Async, so that a host that throws at once
 *  rejects like any other. */
async function raise(
  server: ServerRuntime,
  { sessionID, agent, action, source }: PermissionEvaluation,
  command: string,
  brakeQuestion: string,
): Promise<void> {
  await server.ctx.permission.assert({
    sessionID,
    ...(agent === undefined ? {} : { agent }),
    action,
    resources: [command],
    metadata: { required: true, brakeQuestion, command },
    ...(source?.messageID ? { source: { ...source, id: brakeQuestion } } : {}),
  });
}

/** The refusal the agent reads, with the text that came with the user's no. */
function rejectionMessage(error: unknown): string {
  const text =
    isRecord(error) && typeof error.message === "string"
      ? error.message.trim()
      : "";
  return text === "" ? NOT_APPROVED : `${NOT_APPROVED} ${text}`;
}
