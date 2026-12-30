import { redactSecrets } from "../../utils/redact.ts";

const PREFIX = "The reviewer's model could not answer: ";
const MAX_MESSAGE_LENGTH = 300;

export function modelErrorReason(message: unknown): string {
  if (typeof message !== "string") return `${PREFIX}unknown error`;
  // Redacting before the cut matters: a secret cut in half no longer matches any rule.
  const redacted = redactSecrets(message).trim();
  if (redacted.length === 0) return `${PREFIX}unknown error`;
  const text =
    redacted.length > MAX_MESSAGE_LENGTH
      ? `${redacted.slice(0, MAX_MESSAGE_LENGTH - 3)}...`
      : redacted;
  return `${PREFIX}${text}`;
}
