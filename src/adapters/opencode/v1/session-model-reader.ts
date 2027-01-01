import type {
  SessionModelReader,
  SessionRef,
  SessionStart,
} from "../../../modules/review/services/main-session-model.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { modelText, sessionRef } from "../session-ref.ts";
import { responseData } from "../transport.ts";
import type { ClientResponse, OpenCodeClientLike } from "../types.ts";

const NEWEST_ANSWER_LIMIT = 50;

function storedAgent(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;
  const { agent } = payload;
  return typeof agent === "string" && agent !== "" ? agent : undefined;
}

function agentStart(list: unknown, agent: string): SessionStart {
  if (!Array.isArray(list)) return { by: "unknown" };
  const entry = list.find(
    (item): item is Record<string, unknown> =>
      isRecord(item) && item.name === agent,
  );
  if (entry === undefined) return { by: "unknown" };
  return entry.mode === "primary" || entry.mode === "all"
    ? { by: "user" }
    : { by: "unknown" };
}

export function createV1SessionModelReader(
  client: OpenCodeClientLike,
  directory: string,
  signal: AbortSignal,
): SessionModelReader {
  const sessions = new Map<string, Promise<unknown>>();

  const readSession = (id: string): Promise<unknown> => {
    const known = sessions.get(id);
    if (known !== undefined) return known;
    const pending = (async (): Promise<unknown> => {
      const session = client.session;
      if (session.get === undefined) return undefined;
      return responseData(
        await session.get({ path: { id }, query: { directory }, signal }),
        "session.get",
      );
    })();
    sessions.set(id, pending);
    return pending;
  };

  const readAgents = async (): Promise<unknown> => {
    const app = client.app;
    if (app?.agents === undefined) return undefined;
    const agents = app.agents;
    try {
      const response: ClientResponse<unknown> = await agents.call(app, {
        query: { directory },
        signal,
      });
      return response.error === undefined ? response.data : undefined;
    } catch {
      return undefined;
    }
  };

  return {
    async session(id: string): Promise<SessionRef | undefined> {
      const payload = await readSession(id);
      return payload === undefined ? undefined : sessionRef(payload);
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

    async startedBy(id: string): Promise<SessionStart> {
      const payload = await readSession(id);
      if (sessionRef(payload)?.parentID !== undefined) {
        // OpenCode 1 does not store which session sent a prompt.
        return { by: "unknown" };
      }
      const agent = storedAgent(payload);
      if (agent === undefined) return { by: "user" };
      return agentStart(await readAgents(), agent);
    },
  };
}
