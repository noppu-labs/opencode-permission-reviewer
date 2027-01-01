import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import type {
  SessionSteering,
  SteeringKind,
} from "../../../kernel/session-steering.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { type MatchedRoute, matchRoute } from "./session-steering-routes.ts";

function decodeSessionID(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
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

function parseObject(body: unknown): Record<string, unknown> | undefined {
  if (typeof body !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  return isRecord(parsed) ? parsed : undefined;
}

function isTitleOnly(body: unknown): boolean {
  const parsed = parseObject(body);
  if (parsed === undefined) return false;
  const keys = Object.keys(parsed);
  return keys.length === 1 && keys[0] === "title";
}

type ChildDecision = "none" | "full" | "incomplete";

function childDecision(body: unknown, sessionID: string): ChildDecision {
  const parsed = parseObject(body);
  if (parsed === undefined) return "incomplete";
  if (!Object.hasOwn(parsed, "parentID") || parsed.parentID === sessionID) {
    return "none";
  }
  return "full";
}

function childSteering(
  body: unknown,
  sessionID: string,
): SessionSteering | undefined {
  const decision = childDecision(body, sessionID);
  if (decision === "none") return undefined;
  return {
    kind: "child",
    ownSession: false,
    shownInFull: decision === "full",
  };
}

function isShownInFull(
  method: string,
  kind: SteeringKind,
  metadata: Record<string, unknown> | undefined,
): boolean {
  if (!isRecord(metadata) || !isRecord(metadata.input)) return false;
  const body = metadata.input.body;
  if (body === undefined || body === "") {
    return method === "DELETE" || kind === "automation-run";
  }
  if (typeof body !== "string") return false;
  if (body.endsWith("…")) return false;
  return !/^<\d+ bytes>$/.test(body);
}

type SteeringInput = Pick<
  PermissionEvaluation,
  "action" | "resources" | "metadata"
> & { readonly sessionID: string };

function routeSteering(
  route: MatchedRoute,
  input: SteeringInput,
): SessionSteering | undefined {
  const body = bodyPreview(input.metadata);
  if (route.kind === "update" && isTitleOnly(body)) return undefined;
  if (route.kind === "child") return childSteering(body, input.sessionID);
  const decoded = decodeSessionID(route.sessionID);
  return {
    kind: route.kind,
    ownSession: decoded !== undefined && decoded === input.sessionID,
    shownInFull: isShownInFull(route.method, route.kind, input.metadata),
  };
}

export function steeringOf(input: SteeringInput): SessionSteering | undefined {
  if (input.action !== "opencode_api") return undefined;
  for (const resource of input.resources) {
    const route = matchRoute(resource);
    if (route === undefined) continue;
    const steering = routeSteering(route, input);
    if (steering !== undefined) return steering;
  }
  return undefined;
}
