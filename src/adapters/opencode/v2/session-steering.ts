// The V2 `opencode_api` requests that change or steer a session, and when the
// reviewer leaves them to the user.
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import {
  type ReviewerConfig,
  SESSION_MODEL,
} from "../../../kernel/reviewer-config.ts";

export const STEERING_MESSAGE =
  "This request changes or writes to a session, so the user decides. To start or message another session, use the opencode.session tools instead.";

const STEERS_SESSION =
  /^POST \/api\/session\/[^/]+\/(?:model|agent|prompt|command|synthetic|form\/[^/]+\/reply)$/;

export function isSessionSteering(
  input: Pick<PermissionEvaluation, "action" | "resources">,
): boolean {
  return (
    input.action === "opencode_api" &&
    input.resources.some((resource) => STEERS_SESSION.test(resource))
  );
}

export function asksForSteering(config: ReviewerConfig): boolean {
  return config.model === SESSION_MODEL;
}
