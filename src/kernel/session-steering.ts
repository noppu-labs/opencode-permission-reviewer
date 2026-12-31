export type SteeringKind =
  | "model"
  | "agent"
  | "prompt"
  | "command"
  | "synthetic"
  | "form-reply"
  | "update"
  | "delete"
  | "inbox-update"
  | "inbox-delete"
  | "child"
  | "automation"
  | "automation-update"
  | "automation-run";

/** An `opencode_api` request that changes or writes to a session, or sets up or
 *  starts an automation. */
export interface SessionSteering {
  readonly kind: SteeringKind;
  /** The address names the session that made the request. */
  readonly ownSession: boolean;
  /** False when the host shows the request's body only in part or not at all. */
  readonly shownInFull: boolean;
}
