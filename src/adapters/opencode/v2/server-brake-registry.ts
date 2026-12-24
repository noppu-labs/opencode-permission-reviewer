// The emergency brake's own questions: which are open, which were closed, and
// what the permission hook answers when one of them comes back to it.
import { createHash } from "node:crypto";
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import type { ServerState } from "./server-state.ts";

export type BrakeAnswer =
  | { readonly approved: true }
  | { readonly approved: false; readonly message: string };

export interface BrakeQuestion {
  readonly id: string;
  readonly sessionID: string;
  readonly reason: string;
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
  readonly answer: (answer: BrakeAnswer) => void;
  /** Settles once the command has its final effect. Never rejects. */
  work?: Promise<void>;
}

const CLOSED_QUESTIONS_KEPT = 256;
export const CLOSED_MESSAGE =
  "The question about this command was closed before anyone answered it.";
const OTHER_QUESTION_MESSAGE =
  "This request carries the ID of another question of the emergency brake, so it was refused.";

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

/** When `input` carries the ID of a brake question, open or closed: sets ask
 *  while it is that open question, deny otherwise. A saved "Always" can make it
 *  arrive as allow; a denial by another plugin stands. True when it was one. */
export function settleOwnQuestion(
  server: Pick<ServerState, "brakeQuestions" | "disposed">,
  input: PermissionEvaluation,
): boolean {
  const id = input.metadata?.brakeQuestion;
  const question =
    typeof id === "string" ? server.brakeQuestions.get(id) : undefined;
  if (question === undefined) return false;
  if (question.state === "closed" || server.disposed) {
    question.seen = true;
    input.effect = "deny";
    input.message = CLOSED_MESSAGE;
    return true;
  }
  if (question.subject !== questionSubject(input)) {
    input.effect = "deny";
    input.message = OTHER_QUESTION_MESSAGE;
    return true;
  }
  question.seen = true;
  if (input.effect === "deny") return true;
  input.effect = "ask";
  input.message = question.reason;
  return true;
}
