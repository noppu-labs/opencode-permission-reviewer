import { isRecord } from "../../../utils/is-record.ts";
import { isUsersOwn } from "./context-messages.ts";
import type { LogEntry } from "./user-message-entries.ts";

export type LogAction =
  /** Bring the list in line with the context. */
  | { type: "read" }
  | { type: "mark"; entry: LogEntry }
  /** `text` is null for an item that is not a message of the user. */
  | { type: "queued"; inboxID: string; text: string | null }
  | { type: "cancelled"; inboxID: string }
  | { type: "delivered"; inboxID: string; created: number }
  /** The session is, or was, in another folder. */
  | { type: "away" }
  | { type: "deleted" }
  | { type: "execution" }
  /** An event that only shows the session is in use. */
  | { type: "other" };

const READ: LogAction = { type: "read" };

function queued(inboxID: string, item: unknown): LogAction {
  if (!isRecord(item) || typeof item.type !== "string") return READ;
  const type = "queued";
  if (item.type !== "user") return { type, inboxID, text: null };
  const { payload } = item;
  if (!isRecord(payload) || typeof payload.text !== "string") return READ;
  const text = isUsersOwn(payload.metadata) ? payload.text : null;
  return { type, inboxID, text };
}

function inboxAction(
  type: string,
  created: unknown,
  { inboxID, item }: Record<string, unknown>,
): LogAction {
  if (typeof inboxID !== "string") return READ;
  if (type === "session.inbox.enqueued") return queued(inboxID, item);
  if (type === "session.inbox.cancelled") return { type: "cancelled", inboxID };
  return typeof created === "number"
    ? { type: "delivered", inboxID, created }
    : READ;
}

function actionOf(
  type: unknown,
  created: unknown,
  data: Record<string, unknown>,
): LogAction {
  switch (type) {
    case "session.inbox.enqueued":
    case "session.inbox.cancelled":
    case "session.inbox.delivered":
      return inboxAction(type, created, data);
    case "session.compaction.started":
      return typeof created === "number"
        ? { type: "mark", entry: { compaction: created } }
        : READ;
    case "session.revert.committed":
      return READ;
    case "session.moved":
      return { type: "away" };
    case "session.deleted":
      return { type: "deleted" };
    case "session.execution.started":
      return { type: "execution" };
    default:
      return { type: "other" };
  }
}

/** The action of an event for the log of `here`, or `undefined` when the event
 *  does not concern the log. */
export function logAction(
  event: unknown,
  here: string,
): { sessionID: string; action: LogAction } | undefined {
  if (!isRecord(event) || !isRecord(event.data)) return undefined;
  const { type, created, data, location } = event;
  const { sessionID } = data;
  if (typeof sessionID !== "string") return undefined;
  const action = actionOf(type, created, data);
  const isHere = !isRecord(location) || location.directory === here;
  if (isHere || action.type === "deleted") return { sessionID, action };
  return action.type === "other"
    ? undefined
    : { sessionID, action: { type: "away" } };
}
