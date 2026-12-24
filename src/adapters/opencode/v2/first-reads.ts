import type { LogAction } from "./user-message-event.ts";

/** Decides which events make the log read a session whose row it does not know.
 *  The first event that names the session does, whatever its type, so that the
 *  row is known before OpenCode swaps in a summary it prepared. After that only
 *  a failure calls for another read, and `other` events, which come by the
 *  hundred, never ask for that one. */
export class FirstReads {
  private readonly sessions = new Map<string, "tried" | "failed">();

  /** Whether to read on this event. A yes counts as the attempt. */
  isDue(sessionID: string, type: LogAction["type"]): boolean {
    if (type === "away") {
      this.sessions.delete(sessionID);
      return false;
    }
    if (type === "deleted") {
      // Late events of a deleted session must not ask the host for it.
      this.failed(sessionID);
      return false;
    }
    const attempt = this.sessions.get(sessionID);
    if (attempt === "tried" || (attempt && type === "other")) return false;
    this.sessions.set(sessionID, "tried");
    return true;
  }

  failed(sessionID: string): void {
    this.sessions.set(sessionID, "failed");
  }
}
