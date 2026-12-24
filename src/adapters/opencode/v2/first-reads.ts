import type { LogAction } from "./user-message-event.ts";

/** Decides which events make the log read a session whose row it does not
 *  know. The first event that names the session does, unless it is a move or a
 *  deletion, so that the row is known before OpenCode swaps in a summary it
 *  prepared. After that only a failure or a move calls for another read, and
 *  `other` events, which come by the hundred, never repeat a failed one. */
export class FirstReads {
  private readonly sessions = new Map<string, "tried" | "failed" | "deleted">();

  /** Whether to read on this event. A yes counts as the attempt. */
  claimRead(sessionID: string, type: LogAction["type"]): boolean {
    if (type === "away") {
      this.sessions.delete(sessionID);
      return false;
    }
    if (type === "deleted") {
      this.sessions.set(sessionID, "deleted");
      return false;
    }
    const attempt = this.sessions.get(sessionID);
    if (attempt === "tried" || (attempt === "failed" && type === "other"))
      return false;
    this.sessions.set(sessionID, "tried");
    return true;
  }

  /** Later events of a deleted session must not ask the host for it. */
  isIgnored(sessionID: string, type: LogAction["type"]): boolean {
    return type !== "deleted" && this.sessions.get(sessionID) === "deleted";
  }

  /** Whether the last read failed since the event was heard. A yes counts as
   *  the attempt. */
  claimRetry(sessionID: string): boolean {
    if (this.sessions.get(sessionID) !== "failed") return false;
    this.sessions.set(sessionID, "tried");
    return true;
  }

  /** Only an attempt can fail: a move or a deletion heard since then stands. */
  recordFailure(sessionID: string): void {
    if (this.sessions.get(sessionID) === "tried")
      this.sessions.set(sessionID, "failed");
  }
}
