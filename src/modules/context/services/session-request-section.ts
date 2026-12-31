import type {
  SessionSteering,
  SteeringKind,
} from "../../../kernel/session-steering.ts";

const OWN_TEXTS = {
  child:
    "This request creates a session under another session through OpenCode's own API, in the user's name. Each time the new session finishes running, its last answer goes to that other session and starts its agent.",
  automation:
    "This request creates an automation through OpenCode's own API, in the user's name. An automation runs later by itself: it sends a prompt to a session, or runs code or a shell command.",
  "automation-update":
    "This request changes an automation through OpenCode's own API, in the user's name. An automation runs later by itself: it sends a prompt to a session, or runs code or a shell command. Only the fields that change are shown; the rest of this automation is not known here.",
  "automation-run":
    "This request starts or resumes an automation through OpenCode's own API, in the user's name. The automation sends a prompt to a session, or runs code or a shell command; which of these is not known here.",
} as const;

type OwnKind = keyof typeof OWN_TEXTS;

function isOwnKind(kind: SteeringKind): kind is OwnKind {
  return Object.hasOwn(OWN_TEXTS, kind);
}

const VERBS: Record<
  Exclude<SteeringKind, OwnKind | "delete" | "synthetic">,
  string
> = {
  model: "changes the model of",
  agent: "changes the agent of",
  prompt: "sends a message to",
  command: "runs a command in",
  "form-reply": "answers an open question in",
  update: "changes the title, metadata or archive state of",
  "inbox-update": "changes when a waiting message is delivered in",
  "inbox-delete": "removes a waiting message from",
};

/** The kinds that name their message only by its ID. */
const MESSAGE_KINDS: ReadonlySet<SteeringKind> = new Set([
  "inbox-update",
  "inbox-delete",
]);
const MESSAGE_BY_ID =
  "The request names the message only by its ID; what it says is not known here.";

/** The SESSION_REQUEST evidence section: what the pending request does to a session or an automation. */
export function sessionRequestSection(steering: SessionSteering): string {
  if (isOwnKind(steering.kind)) {
    return `SESSION_REQUEST\n${OWN_TEXTS[steering.kind]}`;
  }
  const target = steering.ownSession
    ? "the session under review"
    : "another session";
  if (steering.kind === "delete") {
    const named = steering.ownSession
      ? ""
      : " The request names that session only by its ID; what is in it is not known here.";
    return `SESSION_REQUEST\nThis request deletes ${target} and its child sessions through OpenCode's own API, in the user's name.${named}`;
  }
  if (steering.kind === "synthetic")
    return `SESSION_REQUEST\nThis request adds a message to ${target} through OpenCode's own API. The user did not type it. The session's model sees it. It starts the session's agent, unless the body sets "resume" to false.`;
  const sentence = `This request ${VERBS[steering.kind]} ${target} through OpenCode's own API, in the user's name.`;
  return `SESSION_REQUEST\n${sentence}${
    MESSAGE_KINDS.has(steering.kind) ? ` ${MESSAGE_BY_ID}` : ""
  }`;
}
