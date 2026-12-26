// The brake's questions on the host's side: the user's reply as the event
// stream shows it, and how an open question is closed and taken back.
import { isRecord } from "../../../utils/is-record.ts";
import {
  type BrakeQuestion,
  CLOSED_MESSAGE,
  endQuestion,
  questionSubject,
} from "./server-brake-registry.ts";
import type { ServerState } from "./server-state.ts";

/** Between two looks for a closed question on the host, 26 seconds in all. */
const CLOSING_PAUSES_MS: readonly number[] = [
  200, 200, 200, 200, 400, 800, 1600, 3200, 6400, 12_800,
];
/** The pauses that are still made once shutdown has begun. */
const SHUTDOWN_PAUSES_MS: readonly number[] = CLOSING_PAUSES_MS.slice(0, 4);

export function startTimer(
  server: Pick<ServerState, "services">,
  ms: number,
  run: () => void,
): () => void {
  const { clock } = server.services;
  if (clock) return clock.after(ms, run);
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

/** Follows `permission.asked` and `permission.replied` for the open questions.
 *  A question that appears after it was closed is closed on the host too. */
export function observeBrakeQuestion(
  server: ServerState,
  event: { type: string; data?: unknown },
): void {
  if (!isRecord(event.data)) return;
  if (event.type === "permission.asked") questionAsked(server, event.data);
  else if (event.type === "permission.replied")
    questionReplied(server, event.data);
}

function questionAsked(
  server: ServerState,
  data: Record<string, unknown>,
): void {
  const { id: requestID, metadata } = data;
  const id = isRecord(metadata) ? metadata.brakeQuestion : undefined;
  const question =
    typeof id === "string" ? server.brakeQuestions.get(id) : undefined;
  if (question === undefined || typeof requestID !== "string") return;
  if (question.subject !== questionSubject(data)) return;
  question.requestID ??= requestID;
  if (question.state === "closed") withdraw(server, question, CLOSED_MESSAGE);
}

function questionReplied(
  server: ServerState,
  { requestID, reply }: Record<string, unknown>,
): void {
  if (typeof requestID !== "string") return;
  if (reply !== "once" && reply !== "always") return;
  for (const question of server.brakeQuestions.values()) {
    if (question.state !== "open" || question.requestID !== requestID) continue;
    question.approved = true;
    if (question.returned) endQuestion(server, question, { approved: true });
    return;
  }
}

/** Closes the open questions of `sessionID`, or all of them. */
export function closeBrakeQuestions(
  server: ServerState,
  sessionID?: string,
): void {
  // A copy: closing a question moves it to the end of the map.
  for (const question of [...server.brakeQuestions.values()])
    if (sessionID === undefined || question.sessionID === sessionID)
      closeBrakeQuestion(server, question, CLOSED_MESSAGE);
}

/** Refuses the command at once, then takes the question back from the host. */
export function closeBrakeQuestion(
  server: ServerState,
  question: BrakeQuestion,
  message: string,
): void {
  if (question.state === "closed") return;
  endQuestion(server, question, { approved: false, message });
  withdraw(server, question, message);
}

/** Runs with the notifications, so that shutdown waits for it, but past their
 *  limit: a question must not stay open because many reports are queued. */
function withdraw(
  server: ServerState,
  question: BrakeQuestion,
  message: string,
): void {
  const work = rejectOnHost(server, question, message).finally(() =>
    server.notifications.delete(work),
  );
  server.notifications.add(work);
}

/** The host creates the question some time after the hook let it pass, so it is
 *  looked for more than once, until `assert` has returned. */
async function rejectOnHost(
  server: ServerState,
  question: BrakeQuestion,
  message: string,
  looks = 0,
): Promise<void> {
  if (question.returned) return;
  let failure: unknown = "it was not found on the host";
  try {
    const requestID =
      question.requestID ?? (await hostRequestID(server, question));
    if (requestID !== undefined) {
      await server.ctx.permission.reply({
        sessionID: question.sessionID,
        requestID,
        decision: "reject",
        message,
      });
      return;
    }
  } catch (error) {
    failure = error;
  }
  const pauses = server.disposed ? SHUTDOWN_PAUSES_MS : CLOSING_PAUSES_MS;
  const ms = pauses[looks];
  if (ms !== undefined) {
    await pauseUntilShutdown(server, ms);
    return rejectOnHost(server, question, message, looks + 1);
  }
  if (!question.returned)
    server.log(
      "An emergency brake question could not be closed",
      String(failure),
    );
}

/** Waits `ms`, or until shutdown begins. */
function pauseUntilShutdown(server: ServerState, ms: number): Promise<void> {
  const { signal } = server.subscription;
  return new Promise((resolve) => {
    const end = (): void => {
      stop();
      signal.removeEventListener("abort", end);
      resolve();
    };
    const stop = startTimer(server, ms, end);
    signal.addEventListener("abort", end);
  });
}

async function hostRequestID(
  server: ServerState,
  { id, sessionID, subject }: BrakeQuestion,
): Promise<string | undefined> {
  const requests = await server.ctx.permission.list({ sessionID });
  return requests.find(
    (request) =>
      request.metadata?.brakeQuestion === id &&
      questionSubject(request) === subject,
  )?.id;
}
