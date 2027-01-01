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
  /** The messages searched for a subagent's task, for a host whose calls always
   *  name their subagent. Without it `messages` is searched, and a call that
   *  names none counts only when it is recent. */
  delegationMessages?(
    sessionID: string,
    directory: string,
    limit: number,
  ): Promise<unknown>;
  session(sessionID: string, directory: string): Promise<unknown>;
}
