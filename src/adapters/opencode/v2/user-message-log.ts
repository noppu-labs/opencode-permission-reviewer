// The user's own messages, kept across compactions. A session's context starts
// at its newest completed compaction, and the in-process host has no
// `message.list` to read past it. The log is an ordered list per session: the
// messages, with a mark where each compaction started.
import type { SessionInfo } from "@opencode/client";
import type { Logger } from "../../../utils/logger.ts";
import { hasExplicitHost } from "./connection.ts";
import { FirstReads } from "./first-reads.ts";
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
import { rowKey, rowOf, storedEntries } from "./user-message-row.ts";

export type LogStorage = Pick<Context["storage"], "get" | "set" | "remove">;

interface Options {
  storage: LogStorage;
  directory: string;
  session: (sessionID: string) => Promise<SessionInfo>;
  context: (sessionID: string) => Promise<ContextMessages>;
  log: Logger;
}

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
  /** Texts of undelivered items by ID, null for what is not the user's. */
  readonly queued: Map<string, string | null>;
}

export class UserMessageLog {
  private readonly states = new Map<string, SessionState>();
  private readonly firstReads = new FirstReads();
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
    if (action.type !== "deleted" && this.firstReads.isDeleted(sessionID))
      return;
    const isDue = this.firstReads.claimRead(sessionID, action.type);
    if (action.type === "other" && !isDue) return;
    this.enqueue(sessionID, () => this.apply(sessionID, action, isDue)).catch(
      (error: unknown) => this.report("Could not record a user message", error),
    );
  }

  /** Waits for queued events, then reads the session. `undefined` for a session
   *  the log does not keep. Rejects when the host or the storage fails. */
  read(sessionID: string): Promise<LogReading | undefined> {
    return this.enqueue(sessionID, () => this.reconcile(sessionID));
  }

  reportUnused(error: unknown): void {
    this.report(
      "Could not use the user message log; the review used the session context",
      error,
    );
  }

  private enqueue<T>(sessionID: string, work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work).catch((error: unknown) => {
      this.state(sessionID).row = undefined;
      this.firstReads.recordFailure(sessionID);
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

  /** `isDue` asks for a read if the row is still unknown after the action. */
  private async apply(
    sessionID: string,
    action: LogAction,
    isDue: boolean,
  ): Promise<void> {
    switch (action.type) {
      case "deleted":
        this.states.delete(sessionID);
        return this.options.storage.remove(rowKey(sessionID));
      case "away":
        this.states.delete(sessionID);
        return;
      case "queued":
        this.state(sessionID).queued.set(action.inboxID, action.text);
        break;
      case "cancelled":
        this.states.get(sessionID)?.queued.delete(action.inboxID);
        break;
      case "delivered":
        if (await this.recordDelivery(sessionID, action)) break;
        await this.reconcile(sessionID);
        return;
      case "mark":
        // First, because a summary that was ready is complete by now, and the
        // context alone would not tell whether the list lacks anything.
        await this.append(sessionID, action.entry);
        await this.reconcile(sessionID);
        return;
      case "read":
        await this.reconcile(sessionID);
        return;
      default:
    }
    if (this.states.get(sessionID)?.row !== undefined) return;
    if (isDue || this.firstReads.claimRetry(sessionID))
      await this.reconcile(sessionID);
  }

  /** `false` when the caller must reconcile instead. */
  private async recordDelivery(
    sessionID: string,
    { inboxID, created }: Extract<LogAction, { type: "delivered" }>,
  ): Promise<boolean> {
    const { queued } = this.state(sessionID);
    const text = queued.get(inboxID);
    queued.delete(inboxID);
    if (text === null || text === undefined) return text === null;
    return this.append(sessionID, loggedMessage(inboxID, text, created));
  }

  /** Adds an entry to the row this instance left. `false` when the caller must
   *  reconcile instead. */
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

  private async reconcile(sessionID: string): Promise<LogReading | undefined> {
    const session = await this.options.session(sessionID);
    if (!isKept(session, this.options.directory)) {
      this.states.delete(sessionID);
      return undefined;
    }
    const context = await this.options.context(sessionID);
    const stored = await this.options.storage.get(rowKey(sessionID));
    const { entries, earlier } = reconciled(
      storedEntries(stored, this.state(sessionID).row, this.report),
      session,
      context,
    );
    await this.write(sessionID, rowOf(stored), entries);
    return { session, context, earlier };
  }

  private async write(
    sessionID: string,
    row: string,
    entries: LogEntry[],
  ): Promise<void> {
    const key = rowOf(entries);
    if (key !== row) await this.options.storage.set(rowKey(sessionID), entries);
    this.state(sessionID).row = key;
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
