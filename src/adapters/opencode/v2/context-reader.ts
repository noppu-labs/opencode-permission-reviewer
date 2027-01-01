import type { SessionInfo } from "@opencode/client";
import type { MessageWithParts } from "../../../modules/context/models/message.ts";
import type { ContextReader } from "../../../modules/context/ports.ts";
import { selectIntentMessages } from "../../../modules/context/services/prompt/context.ts";
import { withTimeout } from "../../../utils/with-timeout.ts";
import {
  contextMessages,
  isUsersOwn,
  userMessage,
} from "./context-messages.ts";
import type { ContextMessage, V2HostApi } from "./host-api.ts";
import type { LoggedMessage } from "./user-message-entries.ts";
import type { LogReading, UserMessageLog } from "./user-message-log.ts";

type Context = V2HostApi;
type IntentLog = Pick<UserMessageLog, "read" | "reportUnused">;

const LOG_TIMEOUT_MS = 2_000;

/** The messages before a staged undo, if any. An undone message that is not
 *  among `messages` counts as older than all of them. */
function beforeUndo<T extends { id: string }>(
  session: SessionInfo,
  messages: ReadonlyArray<T>,
): T[] {
  const undone = session.revert?.messageID;
  const end =
    undone === undefined
      ? messages.length
      : messages.findIndex((message) => message.id === undone);
  return messages.slice(0, Math.max(end, 0));
}

/** The user's messages, without those a staged undo covers. */
function standingUsers(
  session: SessionInfo,
  messages: ReadonlyArray<ContextMessage | LoggedMessage>,
): LoggedMessage[] {
  return beforeUndo(session, messages).filter(
    (message): message is LoggedMessage =>
      !("type" in message) ||
      (message.type === "user" && isUsersOwn(message.metadata)),
  );
}

function intent(
  session: SessionInfo,
  users: LoggedMessage[],
  limit: number,
): MessageWithParts[] {
  return selectIntentMessages(
    users.map((message) => userMessage(session, message)),
    limit,
  );
}

async function logged(
  log: IntentLog,
  sessionID: string,
): Promise<LogReading | undefined> {
  try {
    return await withTimeout(log.read(sessionID), LOG_TIMEOUT_MS);
  } catch (error) {
    log.reportUnused(error);
    return undefined;
  }
}

/** Preserve provenance: synthetic messages and compactions are not user orders. */
export function createV2ContextReader(
  ctx: Context,
  signal: AbortSignal,
  log?: IntentLog,
): ContextReader {
  const located = async (
    sessionID: string,
    directory: string,
  ): Promise<SessionInfo> => {
    const session = await ctx.session.get({ sessionID }, { signal });
    if (session.location.directory !== directory)
      throw new Error("Session location mismatch");
    return session;
  };
  return {
    session: located,
    async messages(
      sessionID: string,
      directory: string,
      limit: number,
    ): Promise<MessageWithParts[]> {
      const session = await located(sessionID, directory);
      const messages = await ctx.session.context({ sessionID }, { signal });
      return contextMessages(session, messages, limit);
    },
    async intentMessages(
      sessionID: string,
      directory: string,
      limit: number,
    ): Promise<MessageWithParts[]> {
      const session = await located(sessionID, directory);
      if (ctx.message) {
        const { data } = await ctx.message.list(
          {
            sessionID,
            type: "user",
            order: "desc",
            limit: Math.min(50, limit * 4),
          },
          { signal },
        );
        const listed = data.slice().reverse();
        return intent(session, standingUsers(session, listed), limit);
      }
      const usesLog = log !== undefined && !session.parentID;
      const reading = usesLog ? await logged(log, sessionID) : undefined;
      // The wait for the log can be long enough for an undo to be staged.
      const read = reading ?? {
        session: usesLog ? await located(sessionID, directory) : session,
        context: await ctx.session.context({ sessionID }, { signal }),
        earlier: [],
      };
      const users = standingUsers(read.session, [
        ...read.earlier,
        ...read.context,
      ]);
      return intent(read.session, users, limit);
    },
    async delegationMessages(
      sessionID: string,
      directory: string,
      limit: number,
    ): Promise<MessageWithParts[]> {
      const session = await located(sessionID, directory);
      const messages = await ctx.session.context({ sessionID }, { signal });
      return contextMessages(session, beforeUndo(session, messages), limit);
    },
  };
}
