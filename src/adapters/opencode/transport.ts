import { isRecord } from "../../utils/is-record.ts";
import type { ClientResponse } from "./types.ts";

export function responseData<T>(response: ClientResponse<T>, label: string): T {
  if (response.error !== undefined)
    throw new Error(`${label} failed: ${JSON.stringify(response.error)}`);
  if (response.data === undefined) throw new Error(`${label} returned no data`);
  return response.data;
}

export function extractStructured(response: Record<string, unknown>): unknown {
  const info = response.info;
  if (typeof info !== "object" || info === null) return;
  return (info as Record<string, unknown>).structured;
}

/** An aborted call without arguments; V1 stores them only once the call is complete. */
function isEmptyAbortedCall(state: unknown): boolean {
  if (!isRecord(state) || state.status !== "error") return false;
  const { input } = state;
  return (
    input === undefined || (isRecord(input) && Object.keys(input).length === 0)
  );
}

/**
 * Whether `parts` holds more than one `StructuredOutput` call; `info.structured`
 * has only the last answer. An aborted call counts if it has input, as that can
 * be a full answer. One without input is left out: V1 leaves it behind when the
 * provider stream drops and the host retries.
 */
export function hasMultipleStructured(
  response: Record<string, unknown>,
): boolean {
  const parts = response.parts;
  if (!Array.isArray(parts)) return false;
  const calls = parts.filter((part: unknown) => {
    if (!isRecord(part)) return false;
    return (
      part.type === "tool" &&
      part.tool === "StructuredOutput" &&
      !isEmptyAbortedCall(part.state)
    );
  });
  return calls.length > 1;
}

/** Collect the plain-text output parts from a text-format reviewer response. */
export function extractText(
  response: Record<string, unknown>,
): string | undefined {
  const parts = response.parts;
  if (!Array.isArray(parts)) return;
  const chunks: string[] = [];
  for (const part of parts) {
    if (typeof part !== "object" || part === null) continue;
    const record = part as Record<string, unknown>;
    if (record.type !== "text") continue;
    if (typeof record.text !== "string") continue;
    chunks.push(record.text);
  }
  if (chunks.length === 0) return;
  return chunks.join("\n");
}

/**
 * Recognize the error shape OpenCode returns when a permission reply arrives
 * for a request that was already resolved (first-writer-wins). The server's
 * `PermissionNotFoundError` is HTTP 404; the raw SDK may surface it as a status
 * code, an error code, or a human-readable message.
 */
export function isAlreadyResolvedError(error: unknown): boolean {
  if (error == null || typeof error !== "object") return false;
  const record = error as Record<string, unknown>;
  const status = record.status;
  if (status === 404 || status === "404") return true;
  const code = typeof record.code === "string" ? record.code : "";
  if (/PermissionNotFound|not_found|notfound|already_resolved/i.test(code))
    return true;
  const message = typeof record.message === "string" ? record.message : "";
  // No `\b` so camelCase "PermissionNotFoundError" and "notfound" still match.
  return /PermissionNotFound|not\s*found|no\s+longer\s+(?:pending|exist)s?|already\s+(?:been\s+)?(?:resolved|answered|replied|closed)/i.test(
    message,
  );
}
