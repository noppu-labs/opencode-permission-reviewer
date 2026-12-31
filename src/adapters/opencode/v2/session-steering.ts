import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import {
  type ReviewerConfig,
  SESSION_MODEL,
} from "../../../kernel/reviewer-config.ts";

export const STEERING_ASK_MESSAGE =
  "This request changes a session or an automation, so the user decides. Use the opencode.session or automation tools instead.";

export const STEERING_DENY_MESSAGE =
  'This request changes a session or an automation, and escalationMode is "deny", so it is denied. Use the opencode.session or automation tools instead.';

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
