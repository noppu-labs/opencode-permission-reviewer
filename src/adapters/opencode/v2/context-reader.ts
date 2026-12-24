import type { SessionInfo } from "@opencode/client";
import type { MessageWithParts } from "../../../modules/context/models/message.ts";
import type { ContextReader } from "../../../modules/context/ports.ts";
import { selectIntentMessages } from "../../../modules/context/services/prompt/context.ts";
import { withTimeout } from "../../../utils/with-timeout.ts";
import { contextMessages, userMessage } from "./context-messages.ts";
import type { ContextMessage, V2HostApi } from "./host-api.ts";
import type { LoggedMessage } from "./user-message-entries.ts";
import type { LogReading, UserMessageLog } from "./user-message-log.ts";

type Context = V2HostApi;
type IntentLog = Pick<UserMessageLog, "read" | "reportUnused">;

const LOG_TIMEOUT_MS = 2_000;

function locatedSession(session: SessionInfo, directory: string): SessionInfo {
  if (session.location.directory !== directory)
    throw new Error("Session location mismatch");
  return session;
}

/** The user's messages, without those a staged undo covers. An undone message
 *  that is not among `messages` counts as older than all of them. */
function standingUsers(
  session: SessionInfo,
  messages: ReadonlyArray<ContextMessage | LoggedMessage>,
): LoggedMessage[] {
  const undone = session.revert?.messageID;
  const end =
    undone === undefined
      ? messages.length
      : messages.findIndex((message) => message.id === undone);
  return messages
    .slice(0, Math.max(end, 0))
    .filter(
      (message): message is LoggedMessage =>
        !("type" in message) || message.type === "user",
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
  return {
    async session(sessionID: string, directory: string): Promise<SessionInfo> {
      return locatedSession(
        await ctx.session.get({ sessionID }, { signal }),
        directory,
      );
    },
    async messages(
      sessionID: string,
      directory: string,
      limit: number,
    ): Promise<MessageWithParts[]> {
      const session = locatedSession(
        await ctx.session.get({ sessionID }, { signal }),
        directory,
      );
      const messages = await ctx.session.context({ sessionID }, { signal });
      return contextMessages(session, messages, limit);
    },
    async intentMessages(
      sessionID: string,
      directory: string,
      limit: number,
    ): Promise<MessageWithParts[]> {
      const session = locatedSession(
        await ctx.session.get({ sessionID }, { signal }),
        directory,
      );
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
      const reading =
        log && !session.parentID ? await logged(log, sessionID) : undefined;
      const read = reading ?? {
        session,
        context: await ctx.session.context({ sessionID }, { signal }),
        earlier: [],
      };
      const users = standingUsers(read.session, [
        ...read.earlier,
        ...read.context,
      ]);
      return intent(read.session, users.slice(-limit), limit);
    },
  };
}
