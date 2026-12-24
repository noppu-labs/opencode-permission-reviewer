/** What this instance knows about one session's log. */
export class SessionWatch {
  /** `complete` from a sync on, until an event may have been missed (`lost`). */
  log: "unknown" | "complete" | "lost" = "unknown";
  /** Messages whose delivery was observed since the last loss. */
  readonly live: Set<string> = new Set();
  /** Items whose delivery does not concern the log. */
  readonly ignored: Set<string> = new Set();
  /** A context that holds nothing newer was read too early to be used. */
  since: number = Number.NEGATIVE_INFINITY;
  /** When the running compaction started. The host stores it with that time. */
  compacting: number | undefined;
  /** Whether a failure of this session was logged. */
  reported = false;

  lose(at: number): void {
    this.log = "lost";
    this.live.clear();
    this.compacting = undefined;
    this.outdate(at);
  }

  /** Contexts that end at `at` or before may not show the session as it is. */
  outdate(at: number): void {
    this.since = Math.max(this.since, at);
  }
}
