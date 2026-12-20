import { APIError } from "@typesafe-ai/sdk";

// A System One endpoint can echo the request's API key in an error response,
// and the SDK copies that text into the error's message, stack and body. The
// invoker passes every failure through here before it leaves the transport.
const REDACTED = "[REDACTED]";
// Servers without auth take a placeholder key, which is too short to be a secret.
const MIN_KEY_LENGTH = 8;
const MAX_CAUSE_DEPTH = 4;

/** Replaces the key and its JSON-escaped form with `[REDACTED]` in the message,
 *  stack and body of the error and of each cause up to depth 4. Mutates in
 *  place and returns the same error. Headers are not touched. */
export function withoutKey(error: unknown, apiKey: string): unknown {
  if (apiKey.length < MIN_KEY_LENGTH) return error;
  const forms = keyForms(apiKey);
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (
    let depth = 0;
    depth <= MAX_CAUSE_DEPTH && current instanceof Error && !seen.has(current);
    depth++
  ) {
    seen.add(current);
    scrubError(current, forms);
    current = current.cause;
  }
  return error;
}

function keyForms(apiKey: string): string[] {
  const escaped = JSON.stringify(apiKey).slice(1, -1);
  return escaped === apiKey ? [apiKey] : [escaped, apiKey];
}

const ELLIPSIS = "…";
const MIN_PREFIX_LENGTH = 4;

function replaceKey(text: string, forms: readonly string[]): string {
  let result = text;
  for (const form of forms) result = result.replaceAll(form, REDACTED);
  // The SDK cuts long bodies out of messages and marks the cut with an ellipsis,
  // which can leave a prefix of the key just before it.
  for (const form of forms)
    for (let length = form.length - 1; length >= MIN_PREFIX_LENGTH; length--)
      result = result.replaceAll(
        form.slice(0, length) + ELLIPSIS,
        REDACTED + ELLIPSIS,
      );
  return result;
}

function scrubError(error: Error, forms: readonly string[]): void {
  const original = { message: error.message, stack: error.stack };
  let message = replaceKey(original.message, forms);
  if (error instanceof APIError) {
    // The SDK builds the message from the body, so rebuild it from the clean
    // body rather than patch a text that may hold a cut-off piece of the key.
    const described = describe(error, error.body) === original.message;
    assign(error, "body", scrubBody(error.body, forms));
    if (described) message = describe(error, error.body);
  }
  assign(error, "message", message);
  if (typeof original.stack === "string")
    assign(
      error,
      "stack",
      replaceKey(
        original.stack.replaceAll(original.message, () => message),
        forms,
      ),
    );
  if (!(error instanceof APIError) && "body" in error)
    assign(error, "body", scrubBody(error.body, forms));
}

/** The message the SDK builds for this error's status and a body. */
function describe(error: APIError, body: unknown): string {
  return APIError.fromResponse(error.status, body, error.headers).message;
}

function scrubBody(body: unknown, forms: readonly string[]): unknown {
  if (typeof body === "string") return replaceKey(body, forms);
  if (typeof body !== "object" || body === null) return body;
  try {
    return JSON.parse(replaceKey(JSON.stringify(body), forms));
  } catch {
    return REDACTED;
  }
}

function assign(error: Error, field: string, value: unknown): void {
  try {
    Object.defineProperty(error, field, {
      value,
      configurable: true,
      writable: true,
    });
  } catch {
    // SDK errors are never frozen; if one were, its text would stay unscrubbed.
  }
}
