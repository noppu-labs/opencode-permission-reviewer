import type { SessionHttpRequest } from "@opencode/plugin/promise/session";
import { openRouterHeaders } from "../../../modules/config/models/openrouter-attribution.ts";

const HOST_REFERER = "https://opencode.ai/";
const HOST_TITLE = "opencode";

// OpenRouter limits some free models to apps it lists, so they keep the host's label.
function isFreeModel(modelID: string): boolean {
  return modelID.endsWith(":free") || modelID === "openrouter/free";
}

/** Whether the headers name OpenCode or nobody; a label the user set stays. */
function hasHostLabelOnly(headers: Headers): boolean {
  return (
    (headers.get("HTTP-Referer") ?? HOST_REFERER) === HOST_REFERER &&
    (headers.get("X-Title") ?? HOST_TITLE) === HOST_TITLE &&
    !headers.has("X-OpenRouter-Title") &&
    !headers.has("X-OpenRouter-Categories")
  );
}

/** Name this plugin instead of OpenCode on a reviewer session's OpenRouter request. */
export function labelOpenRouterRequest(
  sessions: ReadonlyMap<string, unknown>,
  event: SessionHttpRequest,
): void {
  try {
    if (!sessions.has(event.sessionID)) return;
    const label = Object.entries(openRouterHeaders(event.request.url));
    if (label.length === 0 || isFreeModel(event.model.id)) return;
    // Change the headers in place: a host sends the original body only while
    // `event.request` is still the same object.
    const { headers } = event.request;
    if (!hasHostLabelOnly(headers)) return;
    for (const [name, value] of label) headers.set(name, value);
    headers.delete("X-Title");
  } catch {
    // A throw from this hook fails the review, so the request goes out as it is.
  }
}
