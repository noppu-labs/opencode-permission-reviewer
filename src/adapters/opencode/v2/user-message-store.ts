import { invariant } from "../../../utils/invariant.ts";
import { isRecord } from "../../../utils/is-record.ts";
import type { Context } from "./server-state.ts";

export type LogStorage = Pick<
  Context["storage"],
  "get" | "set" | "remove" | "scan"
>;

export interface LogEntry {
  id: string;
  text: string;
  created: number;
  delivered: boolean;
}

type ScanEntry = Awaited<ReturnType<LogStorage["scan"]>>["entries"][number];

export const MAX_DELIVERED = 50;
const SCAN_PAGE = 1_000;

function messagePrefix(sessionID: string): string {
  return `user-message/${sessionID}/`;
}

function stateKey(sessionID: string): string {
  return `user-log/${sessionID}`;
}

function parsed(id: string, value: unknown): LogEntry {
  invariant(
    isRecord(value) &&
      typeof value.text === "string" &&
      typeof value.created === "number" &&
      typeof value.delivered === "boolean",
    "A stored user message is unreadable",
  );
  const { text, created, delivered } = value;
  return { id, text, created, delivered };
}

function oldestFirst(a: LogEntry, b: LogEntry): number {
  if (a.created !== b.created) return a.created - b.created;
  return a.id < b.id ? -1 : 1;
}

async function inOrder<T>(
  items: readonly T[],
  work: (item: T) => Promise<void>,
): Promise<void> {
  // biome-ignore lint/performance/noAwaitInLoops: a failure must stop the later steps, so that what is stored stays an unbroken run of the newest messages
  for (const item of items) await work(item);
}

/** The log's entries in the plugin storage. */
export class UserMessageStore {
  constructor(private readonly storage: LogStorage) {}

  async entry(sessionID: string, id: string): Promise<LogEntry | undefined> {
    const value = await this.storage.get(messagePrefix(sessionID) + id);
    return value === undefined ? undefined : parsed(id, value);
  }

  /** Every entry of the session, oldest first. */
  async entries(sessionID: string): Promise<LogEntry[]> {
    const prefix = messagePrefix(sessionID);
    return (await this.scan(prefix))
      .map(({ key, value }) => parsed(key.slice(prefix.length), value))
      .sort(oldestFirst);
  }

  /** Writes the entries, given oldest first, then trims the session. */
  async put(sessionID: string, entries: readonly LogEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const prefix = messagePrefix(sessionID);
    await inOrder([...entries].reverse(), ({ id, text, created, delivered }) =>
      this.storage.set(prefix + id, { text, created, delivered }),
    );
    const delivered = (await this.entries(sessionID)).filter(
      (entry) => entry.delivered,
    );
    await this.remove(sessionID, delivered.slice(0, -MAX_DELIVERED));
  }

  /** Removes the entries, given oldest first. */
  async remove(sessionID: string, entries: readonly LogEntry[]): Promise<void> {
    const prefix = messagePrefix(sessionID);
    await inOrder(entries, ({ id }) => this.storage.remove(prefix + id));
  }

  async clear(sessionID: string): Promise<void> {
    // First, so that entries a failure leaves behind are covered by nothing.
    await this.storage.remove(stateKey(sessionID));
    const stored = await this.scan(messagePrefix(sessionID));
    await inOrder(stored, ({ key }) => this.storage.remove(key));
  }

  /** The start of the last compaction before which no message is missing. */
  async covered(sessionID: string): Promise<number> {
    const value = await this.storage.get(stateKey(sessionID));
    return isRecord(value) && typeof value.covered === "number"
      ? value.covered
      : Number.NEGATIVE_INFINITY;
  }

  async cover(sessionID: string, covered: number): Promise<void> {
    await this.storage.set(stateKey(sessionID), { covered });
  }

  private async scan(prefix: string): Promise<ScanEntry[]> {
    const found: ScanEntry[] = [];
    let after: string | undefined;
    do {
      // biome-ignore lint/performance/noAwaitInLoops: each page starts where the page before it ended
      const page = await this.storage.scan({
        prefix,
        limit: SCAN_PAGE,
        ...(after === undefined ? {} : { after }),
      });
      found.push(...page.entries);
      after = page.next;
    } while (after !== undefined);
    return found;
  }
}
