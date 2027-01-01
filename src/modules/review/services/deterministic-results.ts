// The review results that need no model: a refusal, an escalation, and what becomes of an emergency-brake finding whose rule is set to ask.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { BrakeAsk } from "../../analysis/brake/brake-finding.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import { applyEscalationDisposition } from "../../decision/escalation.ts";
import { mayGivePreflightDenial } from "../../evidence/ssh/ssh-preflight.ts";
import { boundedText } from "../../status/services/ui-status-extras.ts";

const UNCHECKED_POLICY =
  "Emergency brake: refused without a question, because your policy rules could not be checked and one of them may deny this command.";
const UNCHECKED_SSH_FILE =
  "Emergency brake: refused without a question, because the file this command sends to ssh could not be checked.";

/** A refusal by the emergency brake, or by a deterministic policy. */
export function deny(
  reason: string,
  emergency: boolean,
): ReviewExecutionResult {
  return {
    kind: "deny",
    reason,
    decision: {
      version: 2,
      outcome: "deny",
      risk_level: emergency ? "critical" : "high",
      user_authorization: "unknown",
      scope_alignment: "unknown",
      evidence_completeness: "unknown",
      rationale: reason,
      confidence: 1,
    },
    decisionSource: emergency ? "emergency-brake" : "deterministic-policy",
  };
}

export function escalate(
  reason: string,
  config: ReviewerConfig,
): ReviewExecutionResult {
  return applyEscalationDisposition(
    { kind: "escalate", reason, decisionSource: "deterministic-policy" },
    config,
    "general",
  );
}

/** On one line and at most 300 characters long, because the question shares the
 *  terminal's rows with the request and its choices. */
export function shortened(text = ""): string {
  return boundedText(text.replaceAll(/[\p{Cc}\p{Cf}]+/gu, " "), 300);
}

/** An ask finding as an escalation, or as a deny under
 *  `escalationMode: "deny"`, with `others`: what else would have sent the
 *  command to the user. */
function askEscalation(
  finding: BrakeAsk,
  config: ReviewerConfig,
  others: readonly (string | undefined)[] = [],
): ReviewExecutionResult {
  return applyEscalationDisposition(
    {
      kind: "escalate",
      reason: [finding.reason, ...others.map(shortened)]
        .filter(Boolean)
        .join(" "),
      decisionSource: "emergency-brake",
      resolution: "brake-question",
    },
    config,
    "general",
  );
}

/** An ask finding whose review failed before the policy and the preflight
 *  denial were checked. When one of the two could have refused the command, it
 *  is refused, since a yes would skip that check. */
export function uncheckedAsk(
  finding: BrakeAsk,
  request: PermissionRequest,
  config: ReviewerConfig,
): ReviewExecutionResult {
  if (mayDenyByPolicy(config)) return deny(UNCHECKED_POLICY, true);
  if (mayGivePreflightDenial(request)) return deny(UNCHECKED_SSH_FILE, true);
  return askEscalation(finding, config);
}

/** An ask finding that no enforced rule has denied. Without a capability, or
 *  with only a part of the command analysed, a rule may have missed its match. */
export function checkedAsk(
  finding: BrakeAsk,
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  others: readonly (string | undefined)[],
): ReviewExecutionResult {
  return (envelope.capability === undefined ||
    envelope.parsedCommand?.analysisTruncated === true) &&
    mayDenyByPolicy(config)
    ? deny(UNCHECKED_POLICY, true)
    : askEscalation(finding, config, others);
}

export function mayDenyByPolicy(config: ReviewerConfig): boolean {
  return (
    config.enforcementMode === "enforce" &&
    config.policyRules.some(({ effect }) => effect === "deny")
  );
}
