// The plugin's own questions, the emergency brake's, a session change's and
// another plugin's: which are open, which were closed, and what the permission
// hook answers when one comes back to it.
import { createHash } from "node:crypto";
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import { joinPluginMessage } from "../../../modules/status/services/plugin-message.ts";
import { isRecord } from "../../../utils/is-record.ts";
import type { QuestionTexts } from "./server-question-texts.ts";
import type { ServerState } from "./server-state.ts";

export type BrakeAnswer =
  | { readonly approved: true }
  | { readonly approved: false; readonly message: string };

export interface BrakeQuestion {
  readonly id: string;
  readonly sessionID: string;
  readonly reason: string;
  readonly pluginMessage: string | undefined;
  /** What it asks about. Another request can carry its ID, but not this too. */
  subject: string;
  /** Whether the permission hook has seen it; the host's own rules can refuse it before. */
  seen: boolean;
  state: "open" | "closed";
  /** The host's ID for it, once the host has told. */
  requestID?: string;
  /** Whether the event stream showed the user's yes to this very question. */
  approved: boolean;
  /** Whether `assert` has returned; the host then holds the question no more. */
  returned: boolean;
  readonly texts: QuestionTexts;
  readonly answer: (answer: BrakeAnswer) => void;
  /** Settles once the request has its final effect. Never rejects. */
  work?: Promise<void>;
}

const CLOSED_QUESTIONS_KEPT = 256;

/** The plugin's own question whose ID a request carries under the key of its kind. */
export function carriedQuestion(
  server: Pick<ServerState, "brakeQuestions">,
  metadata: unknown,
): BrakeQuestion | undefined {
  if (!isRecord(metadata)) return undefined;
  for (const key of [
    "brakeQuestion",
    "sessionQuestion",
    "pluginQuestion",
  ] as const) {
    const id = metadata[key];
    if (typeof id !== "string") continue;
    const question = server.brakeQuestions.get(id);
    if (question?.texts.key === key) return question;
  }
  return undefined;
}

/** A hash, because closed questions keep theirs. */
export function questionSubject({
  sessionID,
  action,
  resources,
}: {
  sessionID?: unknown;
  action?: unknown;
  resources?: unknown;
}): string {
  return createHash("sha256")
    .update(JSON.stringify([sessionID, action, resources]))
    .digest("hex");
}

/** Ends the question with its first answer. It stays known, so that the hook
 *  refuses it should it arrive late, until 256 newer ones have closed. */
export function endQuestion(
  server: Pick<ServerState, "brakeQuestions">,
  question: BrakeQuestion,
  answer: BrakeAnswer,
): void {
  if (question.state === "closed") return;
  question.state = "closed";
  const { brakeQuestions } = server;
  brakeQuestions.delete(question.id);
  brakeQuestions.set(question.id, question);
  const closed = [...brakeQuestions.values()].filter(
    ({ state }) => state === "closed",
  );
  for (const { id } of closed.slice(0, -CLOSED_QUESTIONS_KEPT))
    brakeQuestions.delete(id);
  question.answer(answer);
}

/** When `input` carries the ID of one of the plugin's own questions, open or
 *  closed: sets ask while it is that open question, deny otherwise. A saved
 *  "Always" can make it arrive as allow; a denial by another plugin stands. True
 *  when it was one. */
export function settleOwnQuestion(
  server: Pick<ServerState, "brakeQuestions" | "disposed">,
  input: PermissionEvaluation,
): boolean {
  const question = carriedQuestion(server, input.metadata);
  if (question === undefined) return false;
  question.seen = true;
  if (question.state === "closed" || server.disposed) {
    input.effect = "deny";
    input.message = question.texts.closed;
    return true;
  }
  if (question.subject !== questionSubject(input)) {
    input.effect = "deny";
    input.message = question.texts.otherQuestion;
    return true;
  }
  if (input.effect === "deny") return true;
  input.effect = "ask";
  input.message = joinPluginMessage(question.reason, question.pluginMessage);
  return true;
}
