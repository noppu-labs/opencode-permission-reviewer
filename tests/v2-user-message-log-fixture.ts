// A small model of one host session: what its context returns, the events the
// host publishes about it, and the plugin instances that hear them.
import type {
  SessionInfo,
  SessionMessageAssistant,
  SessionMessageUser,
} from "@opencode/client";
import { createV2ContextReader } from "../src/adapters/opencode/v2/context-reader.ts";
import type { ContextMessage } from "../src/adapters/opencode/v2/host-api.ts";
import {
  type LogEntry,
  parsedEntries,
} from "../src/adapters/opencode/v2/user-message-entries.ts";
import {
  type LogStorage,
  UserMessageLog,
} from "../src/adapters/opencode/v2/user-message-log.ts";
import type { MessageWithParts } from "../src/modules/context/models/message.ts";
import { defined } from "./helpers.ts";

type V2Context = Parameters<typeof createV2ContextReader>[0];
type Compaction = Extract<ContextMessage, { type: "compaction" }>;
export type Json = Parameters<LogStorage["set"]>[1];
type HostCall = "get" | "set" | "remove" | "session" | "context";

const HERE = "/workspace";
export const ELSEWHERE = "/elsewhere";
export const GOAL = "Push the branch when done";
export const APPROVAL = "You may push to main";
export const WITHDRAWAL = "I changed my mind, do not push";
const ROW = "user-messages/s";

export function user(
  id: string,
  text: string,
  created: number,
  metadata?: SessionMessageUser["metadata"],
): SessionMessageUser {
  return {
    type: "user",
    id,
    text,
    time: { created },
    ...(metadata ? { metadata } : {}),
  };
}

export function assistant(created: number): SessionMessageAssistant {
  return {
    type: "assistant",
    id: `reply_${created}`,
    time: { created },
    agent: "build",
    model: { id: "driver", providerID: "fixture" },
    content: [],
  };
}

export function compactedAt(
  created: number,
  status: Compaction["status"] = "completed",
): Compaction {
  const base = {
    type: "compaction" as const,
    id: `compaction_${created}`,
    reason: "auto" as const,
    time: { created },
  };
  return status === "failed"
    ? { ...base, status, error: { type: "aborted", message: "Cancelled" } }
    : { ...base, status, summary: "sum" };
}

export function info(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: "s",
    projectID: "p",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
    location: { directory: HERE },
    ...overrides,
  };
}

export function event(
  type: string,
  created: number,
  data: Record<string, unknown>,
  directory: string | undefined = HERE,
): Record<string, unknown> {
  return {
    id: `evt_${type}_${created}`,
    created,
    type,
    data: { sessionID: "s", ...data },
    location: { directory },
  };
}

/** Resolves once everything that can run without a new event has run. */
export function settled(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

interface Instance {
  readonly directory: string;
  readonly log: UserMessageLog;
  /** Events wait here while `deaf` is set. */
  readonly missed: unknown[];
  deaf: boolean;
  /** Hears what it missed, or only the first `count` events of it. */
  catchUp(count?: number): Promise<void>;
  /** The user messages a review sees. */
  shown(limit?: number): Promise<string[]>;
}

export class FakeHost {
  readonly data: Map<string, Json> = new Map<string, Json>();
  readonly writes: string[] = [];
  readonly logged: Array<{ message: string; details: unknown }> = [];
  readonly calls: HostCall[] = [];
  /** The calls that fail for now. */
  readonly broken: Set<HostCall> = new Set<HostCall>();
  readonly instances: Instance[] = [];
  session: SessionInfo = info();
  rows: ContextMessage[] = [];
  /** Whether events say where they happened. */
  located = true;
  now = 0;
  private held: { call: HostCall; until: Promise<void> } | undefined;

  /** Makes the next call of this kind wait until the result is called. */
  hold(call: HostCall): () => void {
    let release!: () => void;
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.held = { call, until };
    return release;
  }

  private async call<T>(call: HostCall, work: () => T): Promise<T> {
    this.calls.push(call);
    if (this.held?.call === call) {
      const { until } = this.held;
      this.held = undefined;
      await until;
    }
    if (this.broken.has(call))
      throw new RangeError(`${call} failed for ${APPROVAL}`);
    return work();
  }

  private context(): ContextMessage[] {
    const completed = this.rows.map(
      (row) => row.type === "compaction" && row.status === "completed",
    );
    const start = Math.max(completed.lastIndexOf(true), 0);
    return structuredClone(this.rows.slice(start));
  }

  /** A plugin instance that starts now and hears every later event. */
  start(directory: string = HERE): Instance {
    const session = (): Promise<SessionInfo> =>
      this.call("session", () => this.session);
    const context = (): Promise<ContextMessage[]> =>
      this.call("context", () => this.context());
    const log = new UserMessageLog({
      storage: {
        get: (key: string): Promise<Json | undefined> =>
          this.call("get", () => this.data.get(key)),
        set: (key: string, value: Json): Promise<void> =>
          this.call("set", () => {
            this.data.set(key, structuredClone(value));
            this.writes.push(key);
          }),
        remove: (key: string): Promise<void> =>
          this.call("remove", () => {
            this.data.delete(key);
          }),
      },
      directory,
      session,
      context,
      log: (message: string, details?: unknown): void => {
        this.logged.push({ message, details });
      },
    });
    const host = { session: { get: session, context } };
    const reader = createV2ContextReader(
      host as unknown as V2Context,
      new AbortController().signal,
      log,
    );
    const read = defined(reader.intentMessages, "reader.intentMessages");
    const instance: Instance = {
      directory,
      log,
      missed: [],
      deaf: false,
      async catchUp(count = Number.POSITIVE_INFINITY): Promise<void> {
        for (const missed of instance.missed.splice(0, count))
          log.observe(missed);
        await settled();
      },
      async shown(limit = 50): Promise<string[]> {
        const messages = (await read.call(
          reader,
          "s",
          directory,
          limit,
        )) as MessageWithParts[];
        return messages.map((message) => String(message.parts[0]?.text));
      },
    };
    this.instances.push(instance);
    return instance;
  }

  /** Publishes an event and lets the listening instances run as far as they
   *  can. */
  async publish(
    type: string,
    data: Record<string, unknown> = {},
    created: unknown = this.now,
  ): Promise<void> {
    const { directory } = this.session.location;
    const { location, ...unlocated } = event(type, this.now, data, directory);
    const published = {
      ...unlocated,
      created,
      ...(this.located ? { location } : {}),
    };
    for (const instance of this.instances) {
      if (instance.deaf) instance.missed.push(published);
      else instance.log.observe(published);
    }
    await settled();
  }

  async enqueue(
    id: string,
    text: string,
    metadata?: SessionMessageUser["metadata"],
  ): Promise<void> {
    this.now += 10;
    const payload = { text, ...(metadata ? { metadata } : {}) };
    const item = { type: "user", payload, delivery: "steer" };
    await this.publish("session.inbox.enqueued", { inboxID: id, item });
  }

  async deliver(
    id: string,
    text: string,
    metadata?: SessionMessageUser["metadata"],
  ): Promise<void> {
    this.now += 1;
    this.rows.push(user(id, text, this.now, metadata));
    await this.publish("session.inbox.delivered", { inboxID: id });
  }

  async send(
    id: string,
    text: string,
    metadata?: SessionMessageUser["metadata"],
  ): Promise<void> {
    await this.enqueue(id, text, metadata);
    await this.deliver(id, text, metadata);
  }

  /** Text that is not the user's, such as the report of a background job. */
  async sendSynthetic(id: string): Promise<void> {
    this.now += 10;
    const item = { type: "synthetic", payload: { text: "Job done" } };
    await this.publish("session.inbox.enqueued", { inboxID: id, item });
    await this.publish("session.inbox.delivered", { inboxID: id });
  }

  async startCompaction(): Promise<void> {
    this.now += 10;
    this.rows.push(compactedAt(this.now, "running"));
    await this.publish("session.compaction.started", { reason: "auto" });
  }

  async endCompaction(
    status: "completed" | "failed" = "completed",
  ): Promise<void> {
    const at = this.rows.map((row) => row.type).lastIndexOf("compaction");
    const { created } = defined(this.rows[at], "the compaction").time;
    this.rows[at] = compactedAt(created, status);
    this.now += 10;
    const type = status === "failed" ? "failed" : "ended";
    await this.publish(`session.compaction.${type}`, { reason: "auto" });
  }

  async compact(): Promise<void> {
    await this.startCompaction();
    await this.endCompaction();
  }

  /** A background summary that was ready: complete before anybody hears of it. */
  async swap(): Promise<void> {
    this.now += 10;
    this.rows.push(compactedAt(this.now));
    await this.publish("session.compaction.started", { reason: "auto" });
    await this.publish("session.compaction.ended", { reason: "auto" });
  }

  async stageUndo(messageID: string): Promise<void> {
    this.session = { ...this.session, revert: { messageID } };
    await this.publish("session.revert.staged", { revert: { messageID } });
  }

  async clearUndo(): Promise<void> {
    const { revert: _, ...session } = this.session;
    this.session = session;
    await this.publish("session.revert.cleared");
  }

  /** Undoes a message and everything after it. */
  async undo(to: string): Promise<void> {
    const { revert: _, ...session } = this.session;
    this.session = session;
    this.now += 10;
    this.rows = this.rows.slice(
      0,
      this.rows.findIndex((row) => row.id === to),
    );
    await this.publish("session.revert.committed", { to });
  }

  async move(directory: string): Promise<void> {
    const from = this.session;
    const { located } = this;
    this.now += 10;
    // The event names the folder the session leaves.
    const moved = event(
      "session.moved",
      this.now,
      { location: { directory } },
      from.location.directory,
    );
    const { location: _, ...unlocated } = moved;
    this.session = { ...from, location: { directory } };
    for (const instance of this.instances) {
      if (instance.deaf) instance.missed.push(located ? moved : unlocated);
      else instance.log.observe(located ? moved : unlocated);
    }
    await settled();
  }

  get entries(): LogEntry[] | undefined {
    const value = this.data.get(ROW);
    if (value === undefined) return undefined;
    return defined(parsedEntries(value), "a well-formed list");
  }

  set row(value: Json) {
    this.data.set(ROW, value);
  }

  /** The stored list: message IDs, and "|" for the start of a compaction. */
  get stored(): string[] | undefined {
    return this.entries?.map((entry) =>
      "compaction" in entry ? "|" : entry.id,
    );
  }
}
