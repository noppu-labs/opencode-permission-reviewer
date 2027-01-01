/** Host-independent reads used to recover actor identity and intent. */
export interface ContextReader {
  messages(
    sessionID: string,
    directory: string,
    limit: number,
  ): Promise<unknown>;
  /** Literal user messages recovered independently of the operational window. */
  intentMessages?(
    sessionID: string,
    directory: string,
    limit: number,
  ): Promise<unknown>;
  /** The messages searched for a subagent's task. With it, a call that names no
   *  subagent never counts. Without it `messages` is searched, and such a call
   *  counts only when it is recent. */
  delegationMessages?(
    sessionID: string,
    directory: string,
    limit: number,
  ): Promise<unknown>;
  session(sessionID: string, directory: string): Promise<unknown>;
}
