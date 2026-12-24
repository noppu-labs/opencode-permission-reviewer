// The user's own messages, kept across compactions. On hosts without
// `message.list` a session's context starts at its newest completed compaction,
// so the reviewer would lose what the user asked for before it. What the log
// returns is always an unbroken run of the newest messages: where one may be
// missing, everything older goes.
import type { SessionInfo } from "@opencode/client";
import type { Logger } from "../../../utils/logger.ts";
import { hasExplicitHost } from "./connection.ts";
import { isReviewerLocation } from "./isolated-location.ts";
import { type ContextMessages, catchUp } from "./user-message-catch-up.ts";
import { sessionLogEvent } from "./user-message-event-shape.ts";
import { UserMessageRecorder } from "./user-message-recorder.ts";
import { type LogStorage, UserMessageStore } from "./user-message-store.ts";

export type { LogStorage } from "./user-message-store.ts";

export interface LoggedMessage {
  id: string;
  text: string;
  time: { created: number };
}

interface Options {
  storage: LogStorage;
  directory: string;
  session: (sessionID: string) => Promise<SessionInfo>;
  log: Logger;
}

export class UserMessageLog {
  private readonly store: UserMessageStore;
  private readonly recorder: UserMessageRecorder;
  private queue: Promise<unknown> = Promise.resolve();
  private unusedReported = false;

  constructor(private readonly options: Options) {
    const { storage, directory, session } = options;
    this.store = new UserMessageStore(storage);
    const { store } = this;
    this.recorder = new UserMessageRecorder({ store, directory, session });
  }

  /** Queues one host event. Never throws. */
  observe(event: unknown): void {
    const known = sessionLogEvent(event, this.options.directory);
    if (!known) return;
    void this.enqueue(async () => {
      try {
        await this.recorder.apply(known);
      } catch (error) {
        const watch = this.recorder.watch(known.sessionID);
        watch.lose(known.created);
        if (!watch.reported)
          this.options.log("Could not record a user message", String(error));
        watch.reported = true;
      }
    });
  }

  /** Adds the context's user messages, after dropping what an unobserved
   *  compaction makes doubtful. Rejects when the storage fails. */
  sync(session: SessionInfo, context: ContextMessages): Promise<void> {
    return this.enqueue(async () => {
      if (!this.recorder.accepts(session)) return;
      const watch = this.recorder.watch(session.id);
      try {
        await catchUp(this.store, watch, session, context);
      } catch (error) {
        watch.log = "lost";
        throw error;
      }
    });
  }

  /** Delivered messages, oldest first. Waits for queued work. Empty after a
   *  loss, until a sync restores the log. */
  recent(sessionID: string): Promise<LoggedMessage[]> {
    return this.enqueue(async () => {
      if (this.recorder.watch(sessionID).log === "lost") return [];
      return (await this.store.entries(sessionID))
        .filter((entry) => entry.delivered)
        .map(({ id, text, created }) => ({ id, text, time: { created } }));
    });
  }

  /** Reports, once per instance, that a review had to do without the log. */
  unused(error: unknown): void {
    if (this.unusedReported) return;
    this.unusedReported = true;
    this.options.log(
      "Could not use the user message log; the review used the session context",
      String(error),
    );
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => undefined);
    return result;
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
