import type { SessionInfo } from "@opencode/client";
import { storedText } from "./user-message-catch-up.ts";
import type {
  CompactionEvent,
  InboxEnqueued,
  InboxSettled,
  RevertCommitted,
  SessionLogEvent,
} from "./user-message-event-shape.ts";
import type { LogEntry, UserMessageStore } from "./user-message-store.ts";
import { SessionWatch } from "./user-message-watch.ts";

interface Options {
  store: UserMessageStore;
  directory: string;
  session: (sessionID: string) => Promise<SessionInfo>;
}

/** The host undoes by position. A message as old as either end of the undo, to
 *  the millisecond, may lie on either side of it. */
function isAmbiguous(
  entries: readonly LogEntry[],
  target: LogEntry,
  undoneAt: number,
): boolean {
  return entries.some(
    ({ id, created, delivered }) =>
      delivered &&
      id !== target.id &&
      (created === target.created || created === undoneAt),
  );
}

/** Applies host events to the stored messages and tracks, per session, whether
 *  one may have been missed. */
export class UserMessageRecorder {
  private readonly store: UserMessageStore;
  private readonly watches = new Map<string, SessionWatch>();
  private readonly deleted = new Set<string>();

  constructor(private readonly options: Options) {
    this.store = options.store;
  }

  watch(sessionID: string): SessionWatch {
    const known = this.watches.get(sessionID);
    if (known) return known;
    const watch = new SessionWatch();
    this.watches.set(sessionID, watch);
    return watch;
  }

  /** Whether the session's messages belong in this instance's log. */
  accepts(session: SessionInfo): boolean {
    return (
      !session.parentID && this.isHere(session) && !this.deleted.has(session.id)
    );
  }

  private isHere(session: SessionInfo): boolean {
    return session.location.directory === this.options.directory;
  }

  /** Records one event. Throws when a lookup or the storage fails. */
  async apply(event: SessionLogEvent): Promise<void> {
    if (event.type === "session.deleted") return this.forget(event.sessionID);
    if (event.type === "away")
      return this.watches.get(event.sessionID)?.lose(event.created);
    const watch = this.watch(event.sessionID);
    switch (event.type) {
      case "session.inbox.enqueued":
        return this.enqueued(watch, event);
      case "session.inbox.delivered":
        return this.delivered(watch, event);
      case "session.inbox.cancelled":
        return this.cancelled(watch, event);
      case "session.revert.committed":
        return this.reverted(watch, event);
      case "session.compaction.started":
        watch.compacting = event.created;
        return;
      case "session.compaction.failed":
        watch.compacting = undefined;
        return;
      case "session.compaction.ended":
        return this.compacted(watch, event);
      case "unreadable":
        watch.lose(event.created);
    }
  }

  private async forget(sessionID: string): Promise<void> {
    this.watches.delete(sessionID);
    this.deleted.add(sessionID);
    await this.store.clear(sessionID);
  }

  private async enqueued(
    watch: SessionWatch,
    event: InboxEnqueued,
  ): Promise<void> {
    const { sessionID, inboxID, text, created } = event;
    if (text === undefined) {
      watch.ignored.add(inboxID);
      return;
    }
    const session = await this.options.session(sessionID);
    if (session.parentID) {
      watch.ignored.add(inboxID);
      return;
    }
    if (!this.isHere(session)) return watch.lose(created);
    // A context can show a message before its events arrive here.
    if ((await this.store.entry(sessionID, inboxID))?.delivered) return;
    await this.store.put(sessionID, [
      { id: inboxID, text: storedText(text), created, delivered: false },
    ]);
  }

  private async delivered(
    watch: SessionWatch,
    event: InboxSettled,
  ): Promise<void> {
    const { sessionID, inboxID, created } = event;
    if (watch.ignored.delete(inboxID)) return;
    const entries = await this.store.entries(sessionID);
    const entry = entries.find(({ id }) => id === inboxID);
    if (!entry) return watch.lose(created);
    const newest = entries.filter((other) => other.delivered).at(-1)?.created;
    // Either a newer context left the message behind, or the clock was set back.
    if (
      !entry.delivered &&
      created < Math.max(watch.since, newest ?? created)
    ) {
      watch.lose(created);
      return this.store.remove(sessionID, [entry]);
    }
    // The host dates and orders a message by its delivery.
    await this.store.put(sessionID, [{ ...entry, created, delivered: true }]);
    watch.live.add(inboxID);
  }

  private async cancelled(
    watch: SessionWatch,
    event: InboxSettled,
  ): Promise<void> {
    watch.ignored.delete(event.inboxID);
    const entry = await this.store.entry(event.sessionID, event.inboxID);
    if (entry && !entry.delivered)
      await this.store.remove(event.sessionID, [entry]);
  }

  private async reverted(
    watch: SessionWatch,
    event: RevertCommitted,
  ): Promise<void> {
    watch.outdate(event.created);
    const entries = await this.store.entries(event.sessionID);
    const target = entries.find((entry) => entry.id === event.to);
    if (
      !target?.delivered ||
      event.created < target.created ||
      isAmbiguous(entries, target, event.created)
    )
      return this.store.clear(event.sessionID);
    await this.store.remove(
      event.sessionID,
      entries.filter(
        ({ created }) => created >= target.created && created <= event.created,
      ),
    );
  }

  private async compacted(
    watch: SessionWatch,
    event: CompactionEvent,
  ): Promise<void> {
    const start = watch.compacting;
    watch.compacting = undefined;
    if (watch.log !== "complete" || start === undefined) return;
    if (
      !event.located &&
      !this.isHere(await this.options.session(event.sessionID))
    )
      return watch.lose(event.created);
    await this.store.cover(event.sessionID, start);
  }
}
