import type { SessionInfo } from "@opencode/client";
import { elideMiddle } from "../../../modules/context/services/prompt-budget.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import type { V2HostApi } from "./host-api.ts";
import {
  type LogEntry,
  MAX_DELIVERED,
  type UserMessageStore,
} from "./user-message-store.ts";
import type { SessionWatch } from "./user-message-watch.ts";

export type ContextMessages = Awaited<
  ReturnType<V2HostApi["session"]["context"]>
>;

/** What one session's log has to change to agree with its context. */
interface CatchUpPlan {
  /** Oldest first. */
  drop: LogEntry[];
  /** Set when the context starts with a compaction nobody observed. */
  cover: number | undefined;
  /** Oldest first. */
  add: LogEntry[];
}

const MAX_MESSAGE_CHARS = 16_000;
const NEVER: number = Number.NEGATIVE_INFINITY;

export function storedText(text: string): string {
  return elideMiddle(redactSecrets(text), MAX_MESSAGE_CHARS);
}

function newestTime(context: ContextMessages): number {
  return context.reduce(
    (newest, message) => Math.max(newest, message.time.created),
    NEVER,
  );
}

/** The context's user messages, without those a fork inherited. */
function ownMessages(
  session: SessionInfo,
  context: ContextMessages,
): LogEntry[] {
  return context.flatMap((message) => {
    if (message.type !== "user") return [];
    const { created } = message.time;
    if (session.fork && created < session.time.created) return [];
    const text = storedText(message.text);
    return [{ id: message.id, text, created, delivered: true }];
  });
}

function compactionTime(context: ContextMessages): number {
  const compaction = context.find(
    (message) =>
      message.type === "compaction" && message.status === "completed",
  );
  return compaction?.time.created ?? NEVER;
}

function sameEntry(a: LogEntry, b: LogEntry | undefined): boolean {
  return (
    a.text === b?.text && a.created === b.created && a.delivered === b.delivered
  );
}

/** `live` holds the messages whose delivery this instance observed: only they
 *  can be newer than the context. */
function planCatchUp(
  session: SessionInfo,
  context: ContextMessages,
  log: {
    entries: readonly LogEntry[];
    covered: number;
    live: ReadonlySet<string>;
  },
): CatchUpPlan {
  const own = ownMessages(session, context);
  const shown = new Set(own.map((message) => message.id));
  const absent = log.entries.filter(
    (entry) => entry.delivered && !shown.has(entry.id),
  );
  const compaction = compactionTime(context);
  // At the same time, it may be the next compaction after the one that ended then.
  const uncovered = compaction >= log.covered;
  // The context holds every message since its compaction, so one that is absent
  // was undone while nobody watched, unless it is newer than the context.
  const gone = absent.filter(
    (entry) => entry.created >= compaction && !log.live.has(entry.id),
  );
  const doubtful = gone.at(-1)?.created ?? (uncovered ? compaction : NEVER);
  const stored = new Map(log.entries.map((entry) => [entry.id, entry]));
  return {
    drop: absent.filter((entry) => entry.created <= doubtful),
    cover: compaction > log.covered ? compaction : undefined,
    add: own
      .slice(-MAX_DELIVERED)
      .filter((message) => !sameEntry(message, stored.get(message.id))),
  };
}

/** Brings the session's log in line with its context, after which the log is
 *  complete. A context read too early for that changes no message. */
export async function catchUp(
  store: UserMessageStore,
  watch: SessionWatch,
  session: SessionInfo,
  context: ContextMessages,
): Promise<void> {
  const newest = newestTime(context);
  // Two contexts can end in the same millisecond, so an equal time proves nothing.
  if (watch.since !== NEVER && newest <= watch.since) {
    if (watch.log !== "complete") watch.log = "lost";
    return;
  }
  // Before the first write: an older context must not follow a sync that failed.
  watch.outdate(newest);
  const entries = await store.entries(session.id);
  const covered = await store.covered(session.id);
  const { live } = watch;
  const plan = planCatchUp(session, context, { entries, covered, live });
  await store.remove(session.id, plan.drop);
  if (plan.cover !== undefined) await store.cover(session.id, plan.cover);
  await store.put(session.id, plan.add);
  watch.log = "complete";
}
