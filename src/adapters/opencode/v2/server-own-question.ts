// The life shared by the plugin's own questions: not the host's prompt, since a
// client may answer that one by itself and it offers to allow the program for
// good. Each is marked `required` and saves nothing, and only the user's yes to
// it, seen on the host event stream, allows the request. One stays registered
// after its answer, until 256 newer ones have closed, and a raise the host
// rejects refuses it. Another plugin's request goes back as an ordinary question
// when the host let the raise pass without a question.
import { randomUUID } from "node:crypto";
import { shortened } from "../../../modules/review/services/deterministic-results.ts";
import { PLUGIN_MESSAGE_PREFIX } from "../../../modules/status/services/plugin-message.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { closeBrakeQuestion, startTimer } from "./server-brake-events.ts";
import {
  type BrakeAnswer,
  type BrakeQuestion,
  endQuestion,
  questionSubject,
} from "./server-brake-registry.ts";
import type { QuestionTexts } from "./server-question-texts.ts";
import { changedActionReason } from "./server-review-outcome.ts";
import type { ReviewRun } from "./server-state.ts";
import type { ServerRuntime } from "./server-status.ts";

/** How long a question waits for an answer. */
export const QUESTION_MS = 30 * 60_000;
/** `assert` can resolve before its reply arrives on the event stream. */
const REPLY_WAIT_MS = 2000;

/** Registers a question about the action in `run`, which the review has left
 *  refused, and settles `run.input.effect` and `message`. Never throws. */
export function openQuestion(
  server: ServerRuntime,
  run: ReviewRun,
  reason: string,
  pluginMessage: string | undefined,
  about: {
    readonly texts: QuestionTexts;
    readonly resources: readonly string[];
  },
  raise: (question: BrakeQuestion) => Promise<void>,
): Promise<void> {
  const { input } = run;
  let answer!: (answer: BrakeAnswer) => void;
  const answered = new Promise<BrakeAnswer>((resolve) => {
    answer = resolve;
  });
  const question: BrakeQuestion = {
    id: randomUUID(),
    sessionID: input.sessionID,
    reason,
    pluginMessage,
    subject: questionSubject({ ...input, resources: about.resources }),
    seen: false,
    state: "open",
    approved: false,
    returned: false,
    texts: about.texts,
    answer,
  };
  server.brakeQuestions.set(question.id, question);
  question.work = settle(server, run, question, raise, answered);
  return question.work;
}

/** `openQuestion` with the request's own resources, metadata and source. */
export function askOwnQuestion(
  server: ServerRuntime,
  run: ReviewRun,
  reason: string,
  pluginMessage: string | undefined,
  texts: QuestionTexts,
): Promise<void> {
  const { input } = run;
  return openQuestion(
    server,
    run,
    shortened(reason),
    pluginMessage,
    { texts, resources: input.resources },
    async (question) => {
      await server.ctx.permission.assert({
        sessionID: input.sessionID,
        ...(input.agent === undefined ? {} : { agent: input.agent }),
        action: input.action,
        resources: [...input.resources],
        metadata: {
          ...(input.metadata ?? {}),
          required: true,
          [texts.key]: question.id,
        },
        ...(input.source === undefined ? {} : { source: input.source }),
      });
    },
  );
}

async function settle(
  server: ServerRuntime,
  run: ReviewRun,
  question: BrakeQuestion,
  raise: (question: BrakeQuestion) => Promise<void>,
  answered: Promise<BrakeAnswer>,
): Promise<void> {
  const { input } = run;
  const { texts } = question;
  const timers = [
    startTimer(server, QUESTION_MS, () =>
      closeBrakeQuestion(server, question, texts.unanswered),
    ),
  ];
  raise(question).then(
    () => {
      question.returned = true;
      if (question.approved) endQuestion(server, question, { approved: true });
      else if (question.state === "open")
        timers.push(
          startTimer(server, REPLY_WAIT_MS, () =>
            endQuestion(
              server,
              question,
              // No `permission.asked` was seen: a later plugin allowed the
              // question, or its events are late. The request goes back as an
              // ordinary question.
              texts.key === "pluginQuestion" && question.requestID === undefined
                ? { approved: false, ordinary: true }
                : { approved: false, message: texts.notApproved },
            ),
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
  const refusal =
    "message" in answer ? answer.message : changedActionReason(server, run);
  if (refusal !== undefined) {
    input.message = refusal;
    return;
  }
  if (!answer.approved) {
    input.effect = "ask";
    return;
  }
  delete input.message;
  input.effect = "allow";
}

export function refusedByHostRules(
  question: BrakeQuestion,
  error: unknown,
): boolean {
  if (question.seen) return false;
  const blocked = (value: unknown): boolean =>
    isRecord(value) && value._tag === "Permission.BlockedError";
  return blocked(error) || (isRecord(error) && blocked(error.error));
}

/** The refusal the agent reads, with the text that came with the user's no. */
function rejectionMessage(question: BrakeQuestion, error: unknown): string {
  const { texts } = question;
  if (refusedByHostRules(question, error)) return texts.refusedByRules;
  const text =
    isRecord(error) && typeof error.message === "string"
      ? error.message.trim()
      : "";
  const messageAt =
    question.pluginMessage === undefined
      ? -1
      : text.indexOf(PLUGIN_MESSAGE_PREFIX.trim());
  const reason = messageAt === -1 ? text : text.slice(0, messageAt).trim();
  return reason === "" ? texts.notApproved : `${texts.notApproved} ${reason}`;
}
