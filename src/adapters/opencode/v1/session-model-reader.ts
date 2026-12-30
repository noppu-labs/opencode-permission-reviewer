import type {
  SessionModelReader,
  SessionStart,
} from "../../../modules/review/services/main-session-model.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { modelText, sessionRef } from "../session-ref.ts";
import { responseData } from "../transport.ts";
import type { OpenCodeClientLike } from "../types.ts";

const NEWEST_ANSWER_LIMIT = 50;

export function createV1SessionModelReader(
  client: OpenCodeClientLike,
  directory: string,
  signal: AbortSignal,
): SessionModelReader {
  return {
    async session(
      id: string,
    ): Promise<{ parentID?: string; model?: string } | undefined> {
      if (client.session.get === undefined) return undefined;
      const payload = responseData(
        await client.session.get({
          path: { id },
          query: { directory },
          signal,
        }),
        "session.get",
      );
      return sessionRef(payload);
    },

    async newestAnswerModel(id: string): Promise<string | undefined> {
      const messages = responseData(
        await client.session.messages({
          path: { id },
          query: { directory, limit: NEWEST_ANSWER_LIMIT },
          signal,
        }),
        "session.messages",
      );
      if (!Array.isArray(messages)) return undefined;
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message: unknown = messages[index];
        if (!isRecord(message) || !isRecord(message.info)) continue;
        const info = message.info;
        if (info.role !== "assistant") continue;
        return modelText({ id: info.modelID, providerID: info.providerID });
      }
      return undefined;
    },

    async startedBy(): Promise<SessionStart> {
      return { by: "user" };
    },
  };
}
