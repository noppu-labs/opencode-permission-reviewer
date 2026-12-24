import type { SessionInfo } from "@opencode/client";
import {
  type LogStorage,
  UserMessageLog,
} from "../src/adapters/opencode/v2/user-message-log.ts";

const HERE = "/workspace";
export const APPROVAL = "You may push to main";
export const WITHDRAWAL = "I changed my mind, do not push";

type SyncContext = Parameters<UserMessageLog["sync"]>[1];
export type StorageCall = "get" | "set" | "remove" | "scan";

type Scan = LogStorage["scan"];
type Json = Awaited<ReturnType<LogStorage["scan"]>>["entries"][number]["value"];

class MemoryStorage implements LogStorage {
  readonly data: Map<string, Json> = new Map<string, Json>();
  /** The call that fails while this is set. */
  broken: StorageCall | undefined;

  private check(call: StorageCall): void {
    if (this.broken === call) throw new Error("storage is down");
  }

  async get(key: string): Promise<Json | undefined> {
    this.check("get");
    return this.data.get(key);
  }

  async set(key: string, value: Json): Promise<void> {
    this.check("set");
    this.data.set(key, structuredClone(value));
  }

  async remove(key: string): Promise<void> {
    this.check("remove");
    this.data.delete(key);
  }

  /** Pages of two, so every read of a longer session has to follow `next`. */
  async scan({ prefix, after }: Parameters<Scan>[0]): ReturnType<Scan> {
    this.check("scan");
    const found = [...this.data]
      .map(([key, value]) => ({ key, value }))
      .filter(({ key }) => key.startsWith(prefix) && (!after || key > after))
      .sort((a, b) => (a.key < b.key ? -1 : 1));
    const entries = found.slice(0, 2);
    const last = entries.at(-1);
    return found.length > entries.length && last
      ? { entries, next: last.key }
      : { entries };
  }
}

export function info(overrides: Record<string, unknown> = {}): SessionInfo {
  return {
    id: "s",
    location: { directory: HERE },
    time: { created: 1 },
    ...overrides,
  } as unknown as SessionInfo;
}

export interface Host {
  storage: MemoryStorage;
  logged: string[];
  /** What `session` answers, by ID; "s" is a top-level session in HERE. */
  sessions: Map<string, SessionInfo>;
  start(): UserMessageLog;
}

export function host(): Host {
  const storage = new MemoryStorage();
  const logged: string[] = [];
  const sessions = new Map([["s", info()]]);
  const start = (): UserMessageLog =>
    new UserMessageLog({
      storage,
      directory: HERE,
      session: async (sessionID: string): Promise<SessionInfo> => {
        const session = sessions.get(sessionID);
        if (!session) throw new Error("session not found");
        return session;
      },
      log: (message: string): void => {
        logged.push(message);
      },
    });
  return { storage, logged, sessions, start };
}

export function event(
  type: string,
  created: number,
  data: Record<string, unknown>,
  directory: string = HERE,
): Record<string, unknown> {
  return {
    id: `evt_${type}_${created}`,
    created,
    type,
    data: { sessionID: "s", ...data },
    location: { directory },
  };
}

export function withoutLocation(
  value: Record<string, unknown>,
): Record<string, unknown> {
  const { location: _, ...rest } = value;
  return rest;
}

export const enqueued = (
  id: string,
  text: string,
  created: number,
): Record<string, unknown> =>
  event("session.inbox.enqueued", created, {
    inboxID: id,
    item: { type: "user", payload: { text }, delivery: "steer" },
  });
export const delivered = (
  id: string,
  created: number,
): Record<string, unknown> =>
  event("session.inbox.delivered", created, { inboxID: id });
export const ended = (created: number): Record<string, unknown> =>
  event("session.compaction.ended", created, { reason: "auto", text: "sum" });
export const started = (created: number): Record<string, unknown> =>
  event("session.compaction.started", created, { reason: "auto" });
export const failed = (created: number): Record<string, unknown> =>
  event("session.compaction.failed", created, { reason: "auto", error: {} });
export const undone = (to: string, created: number): Record<string, unknown> =>
  event("session.revert.committed", created, { to });

export function sent(
  log: UserMessageLog,
  id: string,
  text: string,
  created: number,
): void {
  log.observe(enqueued(id, text, created));
  log.observe(delivered(id, created));
}

/** A compaction the instance observes from its start to its end. */
export function compacted(
  log: UserMessageLog,
  start: number,
  end: number,
): void {
  log.observe(started(start));
  log.observe(ended(end));
}

/** A message an instance that is gone by now recorded. */
export async function earlier(
  log: UserMessageLog,
  id: string,
  text: string,
  created: number,
): Promise<void> {
  sent(log, id, text, created);
  await log.recent("s");
}

export const user = (id: string, text: string, created: number): unknown => ({
  type: "user",
  id,
  text,
  time: { created },
});
export const assistant = (created: number): unknown => ({
  type: "assistant",
  id: `reply_${created}`,
  time: { created },
  content: [],
});
export const compactedAt = (
  created: number,
  status = "completed",
): unknown => ({
  type: "compaction",
  id: `compaction_${created}`,
  status,
  time: { created },
});
export const approval = user("m1", APPROVAL, 10);
export const withdrawal = user("m2", WITHDRAWAL, 20);
export const context = (...messages: unknown[]): SyncContext =>
  messages as SyncContext;

export async function texts(
  log: UserMessageLog,
  sessionID = "s",
): Promise<string[]> {
  return (await log.recent(sessionID)).map((message) => message.text);
}
