import type { SessionInfo } from "@opencode/client";
import type { MessageWithParts } from "../../../modules/context/models/message.ts";
import type { ContextReader } from "../../../modules/context/ports.ts";
import { selectIntentMessages } from "../../../modules/context/services/prompt/context.ts";
import { withTimeout } from "../../../utils/with-timeout.ts";
import { contextMessages, userMessage } from "./context-messages.ts";
import type { V2HostApi } from "./host-api.ts";
import type { LoggedMessage, UserMessageLog } from "./user-message-log.ts";

type Context = V2HostApi;
type IntentLog = Pick<UserMessageLog, "sync" | "recent"> &
  Partial<Pick<UserMessageLog, "unused">>;
type ContextMessage = Awaited<
  ReturnType<V2HostApi["session"]["context"]>
>[number];

const LOG_TIMEOUT_MS = 2_000;

function locatedSession(session: SessionInfo, directory: string): SessionInfo {
  if (session.location.directory !== directory)
    throw new Error("Session location mismatch");
  return session;
}

function contextIntent(
  session: SessionInfo,
  messages: ContextMessage[],
  limit: number,
): MessageWithParts[] {
  const users = messages
    .filter((message) => message.type === "user")
    .slice(-limit);
  const normalized = users.flatMap((message) =>
    message.type === "user" ? [userMessage(session, message)] : [],
  );
  return selectIntentMessages(normalized, limit);
}

async function loggedIntent(
  session: SessionInfo,
  messages: ContextMessage[],
  log: IntentLog,
  limit: number,
): Promise<MessageWithParts[] | undefined> {
  // One bound covers both calls, so a failed or slow log falls back to the context.
  const recent: LoggedMessage[] | undefined = await withTimeout(
    (async () => {
      await log.sync(session, messages);
      return log.recent(session.id);
    })(),
    LOG_TIMEOUT_MS,
  ).catch((error: unknown) => {
    log.unused?.(error);
    return undefined;
  });
  if (!recent || recent.length === 0) return undefined;
  return selectIntentMessages(
    recent.map((message) => userMessage(session, message)),
    limit,
  );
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
        const messages = (
          await ctx.message.list(
            {
              sessionID,
              type: "user",
              order: "desc",
              limit: Math.min(50, limit * 4),
            },
            { signal },
          )
        ).data
          .slice()
          .reverse();
        const normalized = messages.flatMap((message) =>
          message.type === "user" ? [userMessage(session, message)] : [],
        );
        return selectIntentMessages(normalized, limit);
      }
      const messages = await ctx.session.context({ sessionID }, { signal });
      if (log && !session.parentID) {
        const logged = await loggedIntent(session, messages, log, limit);
        if (logged !== undefined) return logged;
      }
      return contextIntent(session, messages, limit);
    },
  };
}
