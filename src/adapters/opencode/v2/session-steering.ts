import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import {
  type ReviewerConfig,
  SESSION_MODEL,
} from "../../../kernel/reviewer-config.ts";
import type { SessionSteering } from "../../../kernel/session-steering.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { matchRoute } from "./session-steering-routes.ts";

export const STEERING_ASK_MESSAGE =
  "This request changes a session or an automation, so the user decides. If the opencode.session or automation tools can do this, use them instead.";

export const STEERING_DENY_MESSAGE =
  'This request changes a session or an automation, and escalationMode is "deny", so it is denied. If the opencode.session or automation tools can do this, use them instead.';

const STEERS_SESSION =
  /^POST \/api\/session\/[^/]+\/(?:model|agent|prompt|command|synthetic|form\/[^/]+\/reply)$/;

const STEERS_AUTOMATION_PREFIX = "/api/experimental/automation";

function isAutomationSteering(resource: string): boolean {
  const split = resource.indexOf(" ");
  if (split < 0) return false;
  const method = resource.slice(0, split);
  if (method !== "POST" && method !== "PATCH") return false;
  const path = resource.slice(split + 1);
  return (
    path === STEERS_AUTOMATION_PREFIX ||
    path.startsWith(`${STEERS_AUTOMATION_PREFIX}/`)
  );
}

export function isSessionSteering(
  input: Pick<PermissionEvaluation, "action" | "resources">,
): boolean {
  return (
    input.action === "opencode_api" &&
    input.resources.some(
      (resource) =>
        STEERS_SESSION.test(resource) || isAutomationSteering(resource),
    )
  );
}

export function asksForSteering(config: ReviewerConfig): boolean {
  return config.model === SESSION_MODEL;
}

function decodeSessionID(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

function bodyPreview(metadata: Record<string, unknown> | undefined): unknown {
  if (!isRecord(metadata) || !isRecord(metadata.input)) return undefined;
  return metadata.input.body;
}

function isTitleOnly(body: unknown): boolean {
  if (typeof body !== "string") return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  if (!isRecord(parsed)) return false;
  const keys = Object.keys(parsed);
  return keys.length === 1 && keys[0] === "title";
}

function isShownInFull(
  method: string,
  metadata: Record<string, unknown> | undefined,
): boolean {
  if (!isRecord(metadata) || !isRecord(metadata.input)) return false;
  const body = metadata.input.body;
  if (body === undefined || body === "") return method === "DELETE";
  if (typeof body !== "string") return false;
  if (body.endsWith("…")) return false;
  return !/^<\d+ bytes>$/.test(body);
}

type SteeringInput = Pick<
  PermissionEvaluation,
  "action" | "resources" | "metadata"
> & { readonly sessionID: string };

export function steeringOf(input: SteeringInput): SessionSteering | undefined {
  if (input.action !== "opencode_api") return undefined;
  for (const resource of input.resources) {
    const route = matchRoute(resource);
    if (route === undefined) continue;
    if (route.kind === "update" && isTitleOnly(bodyPreview(input.metadata))) {
      continue;
    }
    const decoded = decodeSessionID(route.sessionID);
    return {
      kind: route.kind,
      ownSession: decoded !== undefined && decoded === input.sessionID,
      shownInFull: isShownInFull(route.method, input.metadata),
    };
  }
  return undefined;
}
