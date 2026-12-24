// The user's own messages, kept across compactions. A session's context starts
// at its newest completed compaction, and the in-process host has no
// `message.list` to read past it. The log is an ordered list per session: the
// messages, with a mark where each compaction started.
import type { SessionInfo } from "@opencode/client";
import type { Logger } from "../../../utils/logger.ts";
import { hasExplicitHost } from "./connection.ts";
import type { ContextMessages } from "./host-api.ts";
import { isReviewerLocation } from "./isolated-location.ts";
import { logOnce, type ReportOnce } from "./log-once.ts";
import type { Context } from "./server-state.ts";
import {
  appended,
  isKept,
  type LogEntry,
  type LoggedMessage,
  loggedMessage,
  parsedEntries,
  reconciled,
} from "./user-message-entries.ts";
import { type LogAction, logAction } from "./user-message-event.ts";

export type LogStorage = Pick<Context["storage"], "get" | "set" | "remove">;

interface Options {
  storage: LogStorage;
  directory: string;
  session: (sessionID: string) => Promise<SessionInfo>;
  context: (sessionID: string) => Promise<ContextMessages>;
  log: Logger;
}

/** What one read found. */
export interface LogReading {
  session: SessionInfo;
  context: ContextMessages;
  /** The user's messages from before the context, oldest first. */
  earlier: LoggedMessage[];
}

interface SessionState {
  /** The stored row as this instance left it. Unset until a read succeeds, and
   *  again after a failure. */
  row?: string | undefined;
  /** Texts of undelivered items by ID, `undefined` for what is not the user's. */
  readonly queued: Map<string, string | undefined>;
}

function rowKey(sessionID: string): string {
  return `user-messages/${sessionID}`;
}

function rowOf(value: unknown): string {
  return JSON.stringify(value ?? []);
}

export class UserMessageLog {
  private readonly states = new Map<string, SessionState>();
  private readonly report: ReportOnce;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: Options) {
    this.report = logOnce(options.log);
  }

  /** Queues one host event. Never throws. */
  observe(event: unknown): void {
    const known = logAction(event, this.options.directory);
    if (!known) return;
    const { sessionID, action } = known;
    this.enqueue(sessionID, () => this.apply(sessionID, action)).catch(
      (error: unknown) => this.report("Could not record a user message", error),
    );
  }

  /** Waits for queued events, then reads the session. `undefined` for a session
   *  the log does not keep. Rejects when the host or the storage fails. */
  read(sessionID: string): Promise<LogReading | undefined> {
    return this.enqueue(sessionID, () => this.reconcile(sessionID));
  }

  /** Reports that a review had to do without the log. */
  reportUnused(error: unknown): void {
    this.report(
      "Could not use the user message log; the review used the session context",
      error,
    );
  }

  private enqueue<T>(sessionID: string, work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work).catch((error: unknown) => {
      this.state(sessionID).row = undefined;
      throw error;
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  private state(sessionID: string): SessionState {
    const known = this.states.get(sessionID);
    if (known) return known;
    const state: SessionState = { queued: new Map() };
    this.states.set(sessionID, state);
    return state;
  }

  private async apply(sessionID: string, action: LogAction): Promise<void> {
    switch (action.type) {
      case "deleted":
        this.states.delete(sessionID);
        return this.options.storage.remove(rowKey(sessionID));
      case "away":
        this.states.delete(sessionID);
        return;
      case "queued":
        this.state(sessionID).queued.set(action.inboxID, action.text);
        return;
      case "cancelled":
        this.states.get(sessionID)?.queued.delete(action.inboxID);
        return;
      case "delivered":
        return this.delivered(sessionID, action.inboxID, action.created);
      case "mark":
        // First, because a summary that was ready is complete by now, and the
        // context alone would not tell whether the list lacks anything.
        await this.append(sessionID, action.entry);
        break;
      case "read":
    }
    await this.reconcile(sessionID);
  }

  private async delivered(
    sessionID: string,
    inboxID: string,
    created: number,
  ): Promise<void> {
    const { queued } = this.state(sessionID);
    const text = queued.get(inboxID);
    if (queued.delete(inboxID) && text === undefined) return;
    const isStored =
      text !== undefined &&
      (await this.append(sessionID, loggedMessage(inboxID, text, created)));
    if (!isStored) await this.reconcile(sessionID);
  }

  /** Adds an entry to the row this instance left. `false` when only a read can
   *  tell where the entry belongs. */
  private async append(sessionID: string, entry: LogEntry): Promise<boolean> {
    const { row } = this.state(sessionID);
    if (row === undefined) return false;
    const session = await this.options.session(sessionID);
    if (!isKept(session, this.options.directory)) return false;
    const stored = await this.options.storage.get(rowKey(sessionID));
    // Another instance wrote it, and may know less than this one.
    if (rowOf(stored) !== row) return false;
    const entries = appended(parsedEntries(stored) ?? [], entry);
    if (!entries) return false;
    await this.write(sessionID, row, entries);
    return true;
  }

  /** Reads the session and brings its row in line with the context. */
  private async reconcile(sessionID: string): Promise<LogReading | undefined> {
    const session = await this.options.session(sessionID);
    if (!isKept(session, this.options.directory)) {
      this.states.delete(sessionID);
      return undefined;
    }
    const context = await this.options.context(sessionID);
    const stored = await this.options.storage.get(rowKey(sessionID));
    const { entries, earlier } = reconciled(
      this.usable(sessionID, stored),
      session,
      context,
    );
    await this.write(sessionID, rowOf(stored), entries);
    return { session, context, earlier };
  }

  private usable(sessionID: string, stored: unknown): LogEntry[] {
    if (stored === undefined) {
      const { row } = this.state(sessionID);
      if (row !== undefined && row !== rowOf([]))
        this.report("A stored list of user messages went missing");
      return [];
    }
    const entries = parsedEntries(stored);
    if (!entries) this.report("A stored list of user messages was malformed");
    return entries ?? [];
  }

  private async write(
    sessionID: string,
    row: string,
    entries: LogEntry[],
  ): Promise<void> {
    const next = rowOf(entries);
    if (next !== row)
      await this.options.storage.set(rowKey(sessionID), entries);
    this.state(sessionID).row = next;
  }
}

/** The log of a plugin location, or `undefined` where no review reads one: an
 *  explicit host lists the messages itself, and no user writes in a reviewer
 *  location. */
export function createUserMessageLog(
  options: Options,
): UserMessageLog | undefined {
  return hasExplicitHost() || isReviewerLocation(options.directory)
    ? undefined
    : new UserMessageLog(options);
}
