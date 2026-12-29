import { z } from "zod";
import type { ReviewDecision } from "../../../kernel/review-decision.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../../../modules/context/models/review-envelope.ts";
import { buildEvidenceResult } from "../../../modules/context/services/prompt/context.ts";
import {
  buildReviewerPrompt,
  DEFAULT_TENANT_POLICY,
} from "../../../modules/context/services/prompt/policy.ts";
import type { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";

/** The tool a structured reviewer session returns its decision with. */
export const TOOL = "permission_reviewer_result";

/** The decision tool's input: one version 2 review decision; a missing version counts as 2. */
export const resultSchema = z
  .object({
    version: z.literal(2).optional(),
    outcome: z.enum(["allow", "deny", "escalate"]),
    risk_level: z.enum(["low", "medium", "high", "critical"]),
    user_authorization: z.enum(["high", "medium", "low", "unknown"]),
    scope_alignment: z.enum(["aligned", "partial", "misaligned", "unknown"]),
    evidence_completeness: z.enum([
      "sufficient",
      "partial",
      "insufficient",
      "unknown",
    ]),
    rationale: z.string().min(3).max(2000),
    confidence: z.number().min(0).max(1),
    script_analysis: z.string().min(20).max(1500).optional(),
  })
  .strict();

/** Why a decision call was rejected. Never quote `input` here: the text goes
 *  into the reviewer's next prompt. */
function rejectionReasons(input: unknown): string[] {
  const parsed = resultSchema.safeParse(input);
  // `parseDecision` trims the rationale first. It also counts UTF-16 units where
  // zod counts code points, so it can find a text with many emoji too long when
  // zod does not.
  if (parsed.success)
    return parsed.data.rationale.trim().length < 3
      ? ["rationale is missing or invalid"]
      : [];
  const found = new Set(parsed.error.issues.map((issue) => issue.path[0]));
  const unknown = parsed.error.issues.some(
    (issue) => issue.code === "unrecognized_keys",
  );
  const fields = Object.keys(resultSchema.shape).filter((name) =>
    found.has(name),
  );
  return [
    ...(fields.length > 0
      ? [`${fields.join(", ")} is missing or invalid`]
      : []),
    ...(unknown ? ["an unknown field is present"] : []),
  ];
}

export function rejectionNote(input: unknown): string {
  const reasons = rejectionReasons(input);
  const reason =
    reasons.length > 0 ? reasons.join("; ") : "a field is missing or invalid";
  return `Your last ${TOOL} call was rejected: ${reason}. Call it again with every required field.`;
}

/** A review session's prompt and the decisions its reviewer has returned. */
export interface PendingGeneration {
  attempt: ReviewAttempt;
  prompt: string;
  structured: boolean;
  results: ReviewDecision[];
  closing?: boolean;
  rejection?: string;
}

/** Build the review's prompt, folding its evidence completeness into the envelope. */
export function pendingGeneration(
  envelope: ReviewEnvelope,
  attempt: ReviewAttempt,
  config: ReviewerConfig,
): PendingGeneration {
  const evidence = buildEvidenceResult(envelope, config);
  envelope.actionEvidenceComplete =
    envelope.actionEvidenceComplete !== false &&
    evidence.actionEvidenceComplete;
  return {
    attempt,
    prompt: buildReviewerPrompt(
      config.policy ?? DEFAULT_TENANT_POLICY,
      evidence.text,
      config.outputFormat,
      evidence.pendingAction,
    ),
    structured: config.outputFormat === "json_schema",
    results: [],
  };
}
