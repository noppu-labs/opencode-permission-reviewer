import type { SessionInfo, SessionMessageInfo } from "@opencode/client";
import type {
  SessionModelReader,
  SessionRef,
  SessionStart,
} from "../../../modules/review/services/main-session-model.ts";
import { modelText, sessionRef } from "../session-ref.ts";
import type { V2HostApi } from "./host-api.ts";
import {
  contextStart,
  type KnownStarts,
  listedStart,
} from "./session-start.ts";
import { isSessionNotFound } from "./v2-review-cleanup.ts";

async function contextAnswer(
  fetchContext: (id: string) => Promise<SessionMessageInfo[]>,
  id: string,
): Promise<string | undefined> {
  const messages = await fetchContext(id);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.type !== "assistant") continue;
    const model = modelText(message.model);
    if (model !== undefined) return model;
  }
  return undefined;
}

export type SessionReadApi = Pick<V2HostApi, "message"> & {
  session: Pick<V2HostApi["session"], "get" | "context">;
};

export function createV2SessionModelReader(
  client: SessionReadApi,
  signal: AbortSignal,
  starts: KnownStarts,
  earlierUserMessages?: (id: string) => Promise<boolean>,
): SessionModelReader {
  // Make a new reader for each lookup: it caches its reads, so a reused one
  // misses a model switch.
  const sessions = new Map<string, Promise<SessionInfo | undefined>>();
  const contexts = new Map<string, Promise<SessionMessageInfo[]>>();

  const fetchSession = (id: string): Promise<SessionInfo | undefined> => {
    const known = sessions.get(id);
    if (known !== undefined) return known;
    const pending = Promise.resolve()
      .then(() => client.session.get({ sessionID: id }, { signal }))
      .catch((error: unknown) => {
        if (isSessionNotFound(error)) return undefined;
        throw error;
      });
    sessions.set(id, pending);
    return pending;
  };

  const fetchContext = (id: string): Promise<SessionMessageInfo[]> => {
    const known = contexts.get(id);
    if (known !== undefined) return known;
    const pending = client.session.context({ sessionID: id }, { signal });
    contexts.set(id, pending);
    return pending;
  };

  return {
    async session(id: string): Promise<SessionRef | undefined> {
      const session = await fetchSession(id);
      return session === undefined ? undefined : sessionRef(session);
    },

    async newestAnswerModel(id: string): Promise<string | undefined> {
      if (client.message !== undefined) {
        const { data } = await client.message.list(
          { sessionID: id, type: "assistant", order: "desc", limit: 1 },
          { signal },
        );
        const newest = data[0];
        if (newest?.type !== "assistant") return undefined;
        return modelText(newest.model);
      }
      return contextAnswer(fetchContext, id);
    },

    async startedBy(id: string): Promise<SessionStart> {
      const session = await fetchSession(id);
      if (session === undefined) return { by: "unknown" };
      return client.message !== undefined
        ? await listedStart(
            session,
            id,
            client.message,
            signal,
            starts,
            fetchContext,
          )
        : await contextStart(
            session,
            id,
            fetchContext,
            starts,
            earlierUserMessages,
          );
    },
  };
}
