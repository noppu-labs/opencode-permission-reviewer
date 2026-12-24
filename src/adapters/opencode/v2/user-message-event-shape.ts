import { isRecord } from "../../../utils/is-record.ts";

interface Envelope {
  sessionID: string;
  created: number;
  /** Whether the event says where it happened. */
  located: boolean;
}

export type InboxEnqueued = Envelope & {
  type: "session.inbox.enqueued";
  inboxID: string;
  /** Set for user messages only. */
  text: string | undefined;
};

export type InboxSettled = Envelope & {
  type: "session.inbox.delivered" | "session.inbox.cancelled";
  inboxID: string;
};

export type RevertCommitted = Envelope & {
  type: "session.revert.committed";
  to: string;
};

export type CompactionEvent = Envelope & {
  type:
    | "session.compaction.started"
    | "session.compaction.ended"
    | "session.compaction.failed";
};

export type SessionLogEvent =
  | InboxEnqueued
  | InboxSettled
  | RevertCommitted
  | CompactionEvent
  | (Envelope & { type: "session.deleted" })
  /** The session is, or was, in another directory. */
  | (Envelope & { type: "away" })
  /** A type the log needs, with data it cannot use. */
  | (Envelope & { type: "unreadable" });

function enqueued(
  envelope: Envelope,
  data: Record<string, unknown>,
): SessionLogEvent {
  const { inboxID, item } = data;
  if (typeof inboxID !== "string" || !isRecord(item))
    return { ...envelope, type: "unreadable" };
  const type = "session.inbox.enqueued";
  if (item.type !== "user")
    return typeof item.type === "string"
      ? { ...envelope, type, inboxID, text: undefined }
      : { ...envelope, type: "unreadable" };
  const text = isRecord(item.payload) ? item.payload.text : undefined;
  return typeof text === "string"
    ? { ...envelope, type, inboxID, text }
    : { ...envelope, type: "unreadable" };
}

function typed(
  type: string,
  envelope: Envelope,
  data: Record<string, unknown>,
): SessionLogEvent | undefined {
  switch (type) {
    case "session.inbox.enqueued":
      return enqueued(envelope, data);
    case "session.inbox.delivered":
    case "session.inbox.cancelled":
      return typeof data.inboxID === "string"
        ? { ...envelope, type, inboxID: data.inboxID }
        : { ...envelope, type: "unreadable" };
    case "session.revert.committed":
      return typeof data.to === "string"
        ? { ...envelope, type, to: data.to }
        : { ...envelope, type: "unreadable" };
    case "session.compaction.started":
    case "session.compaction.ended":
    case "session.compaction.failed":
    case "session.deleted":
      return { ...envelope, type };
    // The host stops sending a session's events here once it has moved away.
    case "session.moved":
      return { ...envelope, type: "away" };
    default:
      return undefined;
  }
}

/** The event as the log for `here` uses it. `undefined` when it does not
 *  concern the log, names no session or carries no time. */
export function sessionLogEvent(
  value: unknown,
  here: string,
): SessionLogEvent | undefined {
  if (!isRecord(value) || !isRecord(value.data)) return undefined;
  const { type, created, data } = value;
  const { sessionID } = data;
  if (typeof type !== "string" || typeof sessionID !== "string")
    return undefined;
  if (typeof created !== "number" || !Number.isFinite(created))
    return undefined;
  const directory = isRecord(value.location)
    ? value.location.directory
    : undefined;
  const located = typeof directory === "string";
  const envelope = { sessionID, created, located };
  if (located && directory !== here && type !== "session.deleted")
    return { ...envelope, type: "away" };
  return typed(type, envelope, data);
}
