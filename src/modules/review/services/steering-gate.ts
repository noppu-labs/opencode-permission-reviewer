// The steering checks: before a model runs, and on an allow for a steering
// request.
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import { escalate } from "./deterministic-results.ts";

export const STEERING_ASK_MESSAGE =
  "This request changes a session or an automation, so the user decides. If the opencode.session or automation tools can do this, use them instead.";
export const STEERING_DENY_MESSAGE =
  'This request changes a session or an automation, and escalationMode is "deny", so it is denied. If the opencode.session or automation tools can do this, use them instead.';

const NOT_SHOWN =
  "The reviewer cannot see this whole request, so its approval would not count.";
const FORM_REPLY =
  "The reviewer sees the answer but not the question it belongs to, so its approval would not count.";
const AUTOMATION_RUN =
  "The reviewer cannot see what this automation does, so its approval would not count.";
const NOT_CLEAR =
  "The reviewer would allow this, but did not find that the user clearly asked for it.";

/** A steering request that goes to the user before a model runs. */
export function steeringBeforeReview(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): ReviewExecutionResult | undefined {
  const steering = envelope.steering;
  if (steering === undefined) return undefined;
  if (config.sessionSteeringStrictness === "strict")
    return escalate(
      config.escalationMode === "deny"
        ? STEERING_DENY_MESSAGE
        : STEERING_ASK_MESSAGE,
      config,
    );
  if (envelope.actionEvidenceComplete === false)
    return escalate(NOT_SHOWN, config);
  if (
    config.sessionSteeringStrictness !== "permissive" &&
    (steering.kind === "form-reply" || steering.kind === "automation-run")
  )
    return escalate(
      steering.kind === "form-reply" ? FORM_REPLY : AUTOMATION_RUN,
      config,
    );
  return undefined;
}

/** Why an allow for a steering request does not count. */
export function steeringAllowBlocked(
  result: ReviewExecutionResult,
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): string | undefined {
  if (
    envelope.steering === undefined ||
    config.sessionSteeringStrictness === "permissive"
  )
    return undefined;
  return result.decision?.user_authorization === "high" ? undefined : NOT_CLEAR;
}
