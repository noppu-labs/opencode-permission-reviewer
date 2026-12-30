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

export class KnownStarts {
  private readonly starts = new Map<string, SessionStart>();

  get(sessionID: string): SessionStart | undefined {
    return this.starts.get(sessionID);
  }

  remember(sessionID: string, start: SessionStart): void {
    if (start.by === "user") {
      this.starts.delete(sessionID);
      return;
    }
    this.starts.delete(sessionID);
    this.starts.set(sessionID, start);
    while (this.starts.size > MAX_STARTS) {
      const oldest = this.starts.keys().next().value;
      if (oldest === undefined) return;
      this.starts.delete(oldest);
    }
  }
}

function originOf(message: SessionMessageUser): string | undefined {
  if (!isRecord(message.metadata)) return undefined;
  const origin = message.metadata.sessionOrigin;
  if (!isRecord(origin)) return undefined;
  const { sessionID } = origin;
  return typeof sessionID === "string" && sessionID !== ""
    ? sessionID
    : undefined;
}

function startFrom(messages: SessionMessageUser[]): SessionStart {
  if (messages.some((message) => isUsersOwn(message.metadata)))
    return { by: "user" };
  for (const message of messages) {
    const sessionID = originOf(message);
    if (sessionID !== undefined) return { by: "session", sessionID };
  }
  return { by: "unknown" };
}

function userMessages(
  session: SessionInfo,
  messages: readonly SessionMessageInfo[],
): SessionMessageUser[] {
  return messages.filter(
    (message): message is SessionMessageUser =>
      message.type === "user" && !isInherited(session, message),
  );
}

function hasNextPage(cursor: { next?: string | null }): boolean {
  return typeof cursor.next === "string" && cursor.next !== "";
}

function rememberedOrUser(
  starts: KnownStarts,
  sessionID: string,
): SessionStart {
  return starts.get(sessionID) ?? { by: "user" };
}

export async function contextStart(
  session: SessionInfo,
  id: string,
  fetchContext: (id: string) => Promise<SessionMessageInfo[]>,
  starts: KnownStarts,
): Promise<SessionStart> {
  const messages = userMessages(session, await fetchContext(id));
  return messages.length === 0
    ? rememberedOrUser(starts, id)
    : startFrom(messages);
}

export async function listedStart(
  session: SessionInfo,
  id: string,
  message: NonNullable<V2HostApi["message"]>,
  signal: AbortSignal,
  starts: KnownStarts,
): Promise<SessionStart> {
  const first = await message.list(
    { sessionID: id, type: "user", order: "asc", limit: USER_PAGE_SIZE },
    { signal },
  );
  const oldest = userMessages(session, first.data);
  if (oldest.some((entry) => isUsersOwn(entry.metadata))) return { by: "user" };
  let newest: SessionMessageUser[] = [];
  if (hasNextPage(first.cursor)) {
    const last = await message.list(
      { sessionID: id, type: "user", order: "desc", limit: USER_PAGE_SIZE },
      { signal },
    );
    newest = userMessages(session, last.data);
    if (newest.some((entry) => isUsersOwn(entry.metadata)))
      return { by: "user" };
  }
  const deciding = oldest.length > 0 ? oldest : [...newest].reverse();
  return deciding.length === 0
    ? rememberedOrUser(starts, id)
    : startFrom(deciding);
}
