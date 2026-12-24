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
import { hostShowsCommand } from "./server-brake-shown-call.ts";
import { changedActionReason } from "./server-review-outcome.ts";
import type { ReviewRun } from "./server-state.ts";
import type { ServerRuntime } from "./server-status.ts";

export const BRAKE_QUESTION_MS = 30 * 60_000;
/** `assert` can resolve before its reply arrives on the event stream. */
const REPLY_WAIT_MS = 2000;
const NOT_APPROVED =
  "This command was not approved. Do not try it in another form.";
const REFUSED_BY_RULES =
  "OpenCode's own permission rules refused the question about this command, so nobody was asked. Do not try it in another form.";
const PARTIAL_COMMAND =
  "OpenCode gave only parts of this command, so more may run than is shown.";
const UNANSWERED =
  "Nobody answered the question about this command within 30 minutes.";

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
    reason:
      run.normalized?.actionEvidenceComplete === true
        ? reason
        : `${PARTIAL_COMMAND} ${reason}`,
    subject: questionSubject({ ...input, resources: [command] }),
    seen: false,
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
  raiseQuestion(server, run, question, command).then(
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
        message: rejectionMessage(question, error),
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
    await raise(server, input, command, question.id, { resources: [command] });
    return;
  } catch (error) {
    if (!refusedByHostRules(question, error)) throw error;
    if (!(await hostShowsCommand(server, input, command))) throw error;
    const { source } = input;
    if (
      source === undefined ||
      question.state !== "open" ||
      server.disposed ||
      changedActionReason(server, run) !== undefined
    )
      throw error;
    question.subject = questionSubject(input);
    // The desktop app shows the resources and `metadata.input`, never the tool call.
    await raise(server, input, command, question.id, {
      resources: [...input.resources],
      callID: source.id,
      metadata: { input: { command } },
    });
  }
}

function refusedByHostRules(question: BrakeQuestion, error: unknown): boolean {
  if (question.seen) return false;
  const blocked = (value: unknown): boolean =>
    isRecord(value) && value._tag === "Permission.BlockedError";
  return blocked(error) || (isRecord(error) && blocked(error.error));
}

interface QuestionForm {
  resources: readonly string[];
  callID?: string;
  metadata?: { input?: { command: string } };
}

/** The terminal shows the command of the tool call that `callID` names, and the
 *  resources when there is none; an editor over ACP without that call shows the
 *  metadata. The message ID ties the question to its step, whose open requests
 *  the host closes together on a no. Async, so that a host that throws at once
 *  rejects like any other. */
async function raise(
  server: ServerRuntime,
  { sessionID, agent, action, source }: PermissionEvaluation,
  command: string,
  brakeQuestion: string,
  { resources, callID = brakeQuestion, metadata }: QuestionForm,
): Promise<void> {
  await server.ctx.permission.assert({
    sessionID,
    ...(agent === undefined ? {} : { agent }),
    action,
    resources: [...resources],
    metadata: { required: true, brakeQuestion, command, ...metadata },
    ...(source?.messageID ? { source: { ...source, id: callID } } : {}),
  });
}

/** The refusal the agent reads, with the text that came with the user's no. */
function rejectionMessage(question: BrakeQuestion, error: unknown): string {
  if (refusedByHostRules(question, error)) return REFUSED_BY_RULES;
  const text =
    isRecord(error) && typeof error.message === "string"
      ? error.message.trim()
      : "";
  return text === "" ? NOT_APPROVED : `${NOT_APPROVED} ${text}`;
}
