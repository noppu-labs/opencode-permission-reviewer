import type {
  SessionSteering,
  SteeringKind,
} from "../../../kernel/session-steering.ts";

const VERBS: Record<SteeringKind, string> = {
  model: "changes the model of",
  agent: "changes the agent of",
  prompt: "sends a message to",
  command: "runs a command in",
  synthetic: "adds a message to",
  "form-reply": "answers an open question in",
  update: "changes the title, metadata or archive state of",
  delete: "deletes",
  "inbox-update": "changes when a waiting message is delivered in",
  "inbox-delete": "removes a waiting message from",
};

/** The SESSION_REQUEST evidence section: what the pending request does in a session. */
export function sessionRequestSection(steering: SessionSteering): string {
  const target = steering.ownSession
    ? "the session under review"
    : "another session";
  return `SESSION_REQUEST\nThis request ${VERBS[steering.kind]} ${target} through OpenCode's own API, in the user's name.`;
}
