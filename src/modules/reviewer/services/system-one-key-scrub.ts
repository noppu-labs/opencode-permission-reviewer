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

function replaceKey(text: string, forms: readonly string[]): string {
  let result = text;
  for (const form of forms) result = result.replaceAll(form, REDACTED);
  return result;
}

function scrubError(error: Error, forms: readonly string[]): void {
  assign(error, "message", replaceKey(error.message, forms));
  if (typeof error.stack === "string")
    assign(error, "stack", replaceKey(error.stack, forms));
  if ("body" in error) assign(error, "body", scrubBody(error.body, forms));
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
    // A frozen error cannot be rewritten; the wrapper still never forwards the key elsewhere.
  }
}
