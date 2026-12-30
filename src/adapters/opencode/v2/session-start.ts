import type {
  SessionInfo,
  SessionMessageInfo,
  SessionMessageUser,
} from "@opencode/client";
import type { SessionStart } from "../../../modules/review/services/main-session-model.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { isInherited, isUsersOwn } from "./context-messages.ts";
import type { V2HostApi } from "./host-api.ts";

const MAX_STARTS = 256;
const USER_PAGE_SIZE = 20;
const SWITCH_TYPES = new Set([
  "agent-switched",
  "model-switched",
  "location-switched",
]);

export class KnownStarts {
  private readonly starts = new Map<string, SessionStart>();

  get(sessionID: string): SessionStart | undefined {
    return this.starts.get(sessionID);
  }

  /** Only a sender is worth keeping; user and unknown answers are not stored. */
  remember(sessionID: string, start: SessionStart): void {
    if (start.by !== "session") return;
    this.starts.delete(sessionID);
    this.starts.set(sessionID, start);
    while (this.starts.size > MAX_STARTS) {
      const oldest = this.starts.keys().next().value;
      if (oldest === undefined) return;
      this.starts.delete(oldest);
    }
  }

  forget(sessionID: string): void {
    this.starts.delete(sessionID);
  }
}

function originOf(message: SessionMessageInfo): string | undefined {
  if (message.type !== "user" || !isRecord(message.metadata)) return undefined;
  const origin = message.metadata.sessionOrigin;
  if (!isRecord(origin)) return undefined;
  const { sessionID } = origin;
  return typeof sessionID === "string" && sessionID !== ""
    ? sessionID
    : undefined;
}

function oldestOrigin(
  messages: readonly SessionMessageInfo[],
): string | undefined {
  for (const message of messages) {
    const sessionID = originOf(message);
    if (sessionID !== undefined) return sessionID;
  }
  return undefined;
}

function isOwnUser(message: SessionMessageInfo): boolean {
  return message.type === "user" && isUsersOwn(message.metadata);
}

/** Only the user's `/goal` writes this synthetic message; no tool of an agent can. */
function isGoalMessage(message: SessionMessageInfo): boolean {
  if (message.type !== "synthetic" || !isRecord(message.metadata)) return false;
  return (
    message.metadata.source === "goal" &&
    typeof message.metadata.goalID === "string" &&
    message.metadata.goalID !== ""
  );
}

function ownMessages(
  session: SessionInfo,
  messages: readonly SessionMessageInfo[],
): SessionMessageInfo[] {
  return messages.filter((message) => !isInherited(session, message));
}

function listUserMessages(
  session: SessionInfo,
  messages: readonly SessionMessageInfo[],
): SessionMessageUser[] {
  return ownMessages(session, messages).filter(
    (message): message is SessionMessageUser => message.type === "user",
  );
}

function hasNextPage(cursor: { next?: string | null }): boolean {
  return typeof cursor.next === "string" && cursor.next !== "";
}

function ownStart(starts: KnownStarts, id: string): SessionStart {
  starts.forget(id);
  return { by: "user" };
}

async function hasEarlierOwnMessage(
  id: string,
  earlierUserMessages?: (id: string) => Promise<boolean>,
): Promise<boolean> {
  if (earlierUserMessages === undefined) return false;
  try {
    return (await earlierUserMessages(id)) === true;
  } catch {
    return false;
  }
}

/** Steps 3 to 6, shared by the context path and the list path's fallback.
 *  A sender, no turn yet, or a goal is a reason; anything else is unknown
 *  so the user is asked. */
function senderOrLater(
  messages: readonly SessionMessageInfo[],
  id: string,
  starts: KnownStarts,
  checkOrigin: boolean,
): SessionStart {
  if (checkOrigin) {
    const origin = oldestOrigin(messages);
    if (origin !== undefined) {
      starts.remember(id, { by: "session", sessionID: origin });
      return { by: "session", sessionID: origin };
    }
  }
  const remembered = starts.get(id);
  if (remembered?.by === "session")
    return { by: "session", sessionID: remembered.sessionID };
  // Switches only record an API choice before anything ran.
  if (messages.every((message) => SWITCH_TYPES.has(message.type)))
    return { by: "user" };
  if (messages.some(isGoalMessage)) return { by: "user" };
  return { by: "unknown" };
}

export async function contextStart(
  session: SessionInfo,
  id: string,
  fetchContext: (id: string) => Promise<SessionMessageInfo[]>,
  starts: KnownStarts,
  earlierUserMessages?: (id: string) => Promise<boolean>,
): Promise<SessionStart> {
  const messages = ownMessages(session, await fetchContext(id));
  if (messages.some(isOwnUser)) return ownStart(starts, id);
  if (await hasEarlierOwnMessage(id, earlierUserMessages))
    return ownStart(starts, id);
  return senderOrLater(messages, id, starts, true);
}

export async function listedStart(
  session: SessionInfo,
  id: string,
  message: NonNullable<V2HostApi["message"]>,
  signal: AbortSignal,
  starts: KnownStarts,
  fetchContext: (id: string) => Promise<SessionMessageInfo[]>,
): Promise<SessionStart> {
  const first = await message.list(
    { sessionID: id, type: "user", order: "asc", limit: USER_PAGE_SIZE },
    { signal },
  );
  const oldest = listUserMessages(session, first.data);
  if (oldest.some(isOwnUser)) return ownStart(starts, id);
  let newest: SessionMessageUser[] = [];
  if (hasNextPage(first.cursor)) {
    const last = await message.list(
      { sessionID: id, type: "user", order: "desc", limit: USER_PAGE_SIZE },
      { signal },
    );
    newest = listUserMessages(session, last.data);
    if (newest.some(isOwnUser)) return ownStart(starts, id);
  }
  const deciding = oldest.length > 0 ? oldest : [...newest].reverse();
  const origin = oldestOrigin(deciding);
  if (origin !== undefined) {
    starts.remember(id, { by: "session", sessionID: origin });
    return { by: "session", sessionID: origin };
  }
  const context = ownMessages(session, await fetchContext(id));
  return senderOrLater(context, id, starts, false);
}
