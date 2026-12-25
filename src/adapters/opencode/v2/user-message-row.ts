import type { ReportOnce } from "./log-once.ts";
import { type LogEntry, parsedEntries } from "./user-message-entries.ts";

export function rowKey(sessionID: string): string {
  return `user-messages/${sessionID}`;
}

/** A stored value in the form in which two rows are compared. */
export function rowOf(value: unknown): string {
  return JSON.stringify(value ?? []);
}

/** The entries of a stored value. A damaged row, and one that is gone although
 *  this instance left `known`, count as empty. */
export function storedEntries(
  value: unknown,
  known: string | undefined,
  report: ReportOnce,
): LogEntry[] {
  if (value === undefined) {
    if (known !== undefined && known !== rowOf([]))
      report("A stored list of user messages went missing");
    return [];
  }
  const entries = parsedEntries(value);
  if (!entries) report("A stored list of user messages was malformed");
  return entries ?? [];
}
