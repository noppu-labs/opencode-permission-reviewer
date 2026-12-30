import { REDACT, redactSecrets } from "../../utils/redact.ts";

const PREFIX = "The reviewer's model could not answer: ";
const MAX_MESSAGE_LENGTH = 300;
const TOKEN_RUN = /[A-Za-z0-9_-]{20,}/g;

// An error can repeat a key; hiding a request ID as well costs nothing.
function redactTokenRuns(text: string): string {
  return text.replace(TOKEN_RUN, (run) =>
    run.startsWith("sk-") ||
    (/[A-Za-z]/.test(run) && /[0-9]/.test(run) && /[A-Za-z0-9]{16,}/.test(run))
      ? REDACT("token")
      : run,
  );
}

export function modelErrorReason(message: unknown): string {
  if (typeof message !== "string") return `${PREFIX}unknown error`;
  // Redacting before the cut matters: a secret cut in half no longer matches any rule.
  const redacted = redactTokenRuns(redactSecrets(message)).trim();
  if (redacted.length === 0) return `${PREFIX}unknown error`;
  const text =
    redacted.length > MAX_MESSAGE_LENGTH
      ? `${redacted.slice(0, MAX_MESSAGE_LENGTH - 3)}...`
      : redacted;
  return `${PREFIX}${text}`;
}
