// The steering checks: before a model runs, and on an allow for a steering
// request.
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import { escalate } from "./deterministic-results.ts";

const NOT_SHOWN =
  "The reviewer cannot see this whole request, so its approval would not count.";
const FORM_REPLY =
  "The reviewer sees the answer but not the question it belongs to, so the user decides.";
const NOT_CLEAR =
  "The reviewer would allow this, but did not find that the user clearly asked for it.";

/** A steering request that goes to the user before a model runs. */
export function steeringBeforeReview(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): ReviewExecutionResult | undefined {
  const steering = envelope.steering;
  if (steering === undefined) return undefined;
  if (envelope.actionEvidenceComplete === false)
    return escalate(NOT_SHOWN, config);
  if (
    config.sessionSteeringStrictness !== "permissive" &&
    steering.kind === "form-reply"
  )
    return escalate(FORM_REPLY, config);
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
