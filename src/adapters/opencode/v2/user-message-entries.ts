import type { SessionInfo, SessionMessageUser } from "@opencode/client";
import { elideMiddle } from "../../../modules/context/services/prompt-budget.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import { isInherited } from "./context-messages.ts";
import type { ContextMessages } from "./host-api.ts";

export type LoggedMessage = Pick<SessionMessageUser, "id" | "text" | "time">;

/** A mark: when a compaction started. */
type CompactionMark = { compaction: number };

export type LogEntry = LoggedMessage | CompactionMark;

const MAX_ENTRIES = 50;
const MAX_MESSAGE_CHARS = 16_000;

export function loggedMessage(
  id: string,
  text: string,
  created: number,
): LoggedMessage {
  const stored = elideMiddle(redactSecrets(text), MAX_MESSAGE_CHARS);
  return { id, text: stored, time: { created } };
}

/** Whether the log of `directory` keeps the session: a top-level one in that
 *  folder that a user writes in. */
export function isKept(session: SessionInfo, directory: string): boolean {
  return (
    !session.parentID &&
    session.location.directory === directory &&
    session.metadata?.homeMemoryMaintenance !== true
  );
}

/** Only messages the user sent. */
export function isUsersOwn(metadata: unknown): boolean {
  return !isRecord(metadata) || metadata.sessionOrigin === undefined;
}

function isMark(entry: LogEntry): entry is CompactionMark {
  return "compaction" in entry;
}

function isEntry(value: unknown): value is LogEntry {
  if (!isRecord(value)) return false;
  if ("compaction" in value) return typeof value.compaction === "number";
  const { id, text, time } = value;
  return (
    typeof id === "string" &&
    typeof text === "string" &&
    isRecord(time) &&
    typeof time.created === "number"
  );
}

/** `undefined` when the stored value is not a list of entries. */
export function parsedEntries(value: unknown): LogEntry[] | undefined {
  return Array.isArray(value) && value.every(isEntry) ? value : undefined;
}

function startOf(entry: LogEntry): number {
  return isMark(entry) ? entry.compaction : entry.time.created;
}

function isSame(a: LogEntry, b: LogEntry): boolean {
  if (isMark(a) || isMark(b))
    return isMark(a) && isMark(b) && a.compaction === b.compaction;
  return a.id === b.id;
}

/** The entries with a new one at the end, the same entries when they hold it
 *  already, or `undefined` when it is older than the newest of them. */
export function appended(
  entries: LogEntry[],
  entry: LogEntry,
): LogEntry[] | undefined {
  if (entries.some((known) => isSame(known, entry))) return entries;
  const newest = entries.at(-1);
  if (newest && startOf(entry) < startOf(newest)) return undefined;
  return [...entries, entry].slice(-MAX_ENTRIES);
}

function ownEntries(
  session: SessionInfo,
  context: ContextMessages,
): LogEntry[] {
  return context.flatMap((message): LogEntry[] => {
    const { created } = message.time;
    if (message.type === "compaction")
      return message.status === "failed" ? [] : [{ compaction: created }];
    if (
      message.type !== "user" ||
      !isUsersOwn(message.metadata) ||
      isInherited(session, message)
    )
      return [];
    return [loggedMessage(message.id, message.text, created)];
  });
}

/** Brings the stored entries in line with the context, which decides everything
 *  from its completed compaction on. What stands before a compaction cannot
 *  change while that compaction stands, so the entries before its mark are
 *  right. Without the mark they may lack some, and none is kept. */
export function reconciled(
  stored: readonly LogEntry[],
  session: SessionInfo,
  context: ContextMessages,
): { entries: LogEntry[]; earlier: LoggedMessage[] } {
  const start = context.find(
    (message) =>
      message.type === "compaction" && message.status === "completed",
  )?.time.created;
  const marks = stored.map((entry) => (isMark(entry) ? entry.compaction : NaN));
  const mark = start === undefined ? -1 : marks.lastIndexOf(start);
  const before = stored.slice(0, Math.max(mark, 0));
  return {
    entries: [...before, ...ownEntries(session, context)].slice(-MAX_ENTRIES),
    earlier: before.flatMap((entry) => (isMark(entry) ? [] : [entry])),
  };
}
