// The reviewer-rating audit cases shared by the V1 and V2 record tests.

import { expect } from "bun:test";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type { ReviewAuditRecord } from "../src/modules/audit/models/audit-record.ts";
import { deny } from "../src/modules/review/services/deterministic-results.ts";
import { decision, systemOneScores } from "./helpers.ts";

interface ReviewerRatingCase {
  title: string;
  result: ReviewExecutionResult;
  rating: Pick<ReviewAuditRecord, "reviewerEvidence" | "reviewerRationale">;
}

export const REVIEWER_RATING_CASES: ReviewerRatingCase[] = [
  {
    title:
      "an allow rated partial that became a question keeps the reviewer's rationale",
    result: {
      kind: "escalate",
      reason:
        "The reasoning reviewer did not find sufficient evidence to approve this request.",
      decision: decision("allow", {
        evidence_completeness: "partial",
        rationale: "The command only prints a fixed string.",
      }),
    },
    rating: {
      reviewerEvidence: "partial",
      reviewerRationale: "The command only prints a fixed string.",
    },
  },
  {
    title: "a denial by the emergency brake carries neither rating field",
    result: deny("The emergency brake refused the command.", true),
    rating: {},
  },
  {
    title: "a denial by a policy carries neither rating field",
    result: deny("The policy refused the command.", false),
    rating: {},
  },
  {
    title: "an allow that a gate stopped keeps the reviewer's rationale",
    result: {
      kind: "escalate",
      reason:
        "Automatic approval is blocked: a material part of the pending action was elided, truncated or hidden by secret redaction in the reviewer evidence, so the model judged an incomplete view of the action.",
      decision: decision("allow", {
        evidence_completeness: "partial",
        rationale: "The command only prints a fixed string.",
      }),
      decisionSource: "deterministic-policy",
      escalationDisposition: "manual",
    },
    rating: {
      reviewerEvidence: "partial",
      reviewerRationale: "The command only prints a fixed string.",
    },
  },
  {
    title:
      "an allow that a gate turned into a denial keeps the reviewer's rationale",
    result: {
      kind: "deny",
      reason:
        "Automatic approval is blocked: the evidence covers only part of the action, so the command is refused.",
      decision: decision("allow", {
        evidence_completeness: "partial",
        rationale: "The command only prints a fixed string.",
      }),
      decisionSource: "deterministic-policy",
      escalationDisposition: "deny",
    },
    rating: {
      reviewerEvidence: "partial",
      reviewerRationale: "The command only prints a fixed string.",
    },
  },
  {
    title:
      "a reasoning reviewer's answer after a hand-over keeps its rationale",
    result: {
      kind: "escalate",
      reason:
        "Reviewer judged the request misaligned with the stated intent; manual review required.",
      decision: decision("allow", {
        evidence_completeness: "partial",
        rationale: "The command only prints a fixed string.",
      }),
      decisionSource: "llm-reviewer",
      systemOne: systemOneScores(),
      reviewerEscalatedFrom: {
        model: "opencode/jev-1.13-free",
        reason: "Jev was unsure.",
        trigger: "jev-uncertain-allow",
      },
    },
    rating: {
      reviewerEvidence: "partial",
      reviewerRationale: "The command only prints a fixed string.",
    },
  },
  {
    title:
      "a plain allow whose reason is the rationale leaves out the rationale",
    result: {
      kind: "allow",
      reason: "The action is narrow, reversible, and explicitly requested.",
      decision: decision("allow"),
    },
    rating: { reviewerEvidence: "sufficient" },
  },
  {
    title: "a result without a decision carries neither rating field",
    result: { kind: "escalate", reason: "unsure" },
    rating: {},
  },
  {
    title: "System One's own question leaves out its fixed rationale",
    result: {
      kind: "escalate",
      reason: "System One explicitly requested a reasoning or human review.",
      decision: decision("escalate", {
        evidence_completeness: "partial",
        rationale: "Material evidence is insufficient or contradictory.",
      }),
      systemOne: systemOneScores(),
    },
    rating: { reviewerEvidence: "partial" },
  },
  {
    title: "an escalation whose reason starts with the rationale leaves it out",
    result: {
      kind: "escalate",
      reason:
        "Material evidence is insufficient or contradictory. To inspect this script, stage its exact bytes locally.",
      decision: decision("escalate", {
        evidence_completeness: "insufficient",
        rationale: "Material evidence is insufficient or contradictory.",
      }),
    },
    rating: { reviewerEvidence: "insufficient" },
  },
];

export function expectReviewerRating(
  record: Record<string, unknown>,
  rating: Pick<ReviewAuditRecord, "reviewerEvidence" | "reviewerRationale">,
): void {
  const picked: Record<string, unknown> = {};
  if (Object.hasOwn(record, "reviewerEvidence"))
    picked.reviewerEvidence = record.reviewerEvidence;
  if (Object.hasOwn(record, "reviewerRationale"))
    picked.reviewerRationale = record.reviewerRationale;
  expect(picked).toStrictEqual(rating);
}
