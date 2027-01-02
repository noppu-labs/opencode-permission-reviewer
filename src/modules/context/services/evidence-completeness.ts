// Whether the reviewer saw the action in full, and why the evidence falls short: purpose, the pending section, the verified script.

import type { ActionPurpose } from "../../../kernel/actor-context-types.ts";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { VerifiedScriptEvidence } from "../../evidence/ssh/verified-ssh-script.ts";
import {
  type ActorResolution,
  RESOLUTION_FAILED_REASON,
} from "../models/unknown-resolution.ts";
import {
  type PendingSectionResult,
  pendingPermissionSection,
} from "./pending-permission.ts";

interface ActionCompleteness {
  purposeOk: boolean;
  /** False also when the verified script could not stand in for its content. */
  actionEvidenceComplete: boolean;
  reasons: string[];
}

const ACTION_CUT_REASON =
  "pending action was elided or truncated in the evidence";
const ACTION_HIDDEN_REASON =
  "secret redaction hid part of the pending action from the reviewer";
const SCRIPT_UNAVAILABLE_REASON =
  "verified script content was unavailable or did not match its hash";
export const TRANSCRIPT_SHORTENED_REASON =
  "older messages were left out to fit the model's context window";

const GAP_REASONS = new Set([
  ACTION_CUT_REASON,
  ACTION_HIDDEN_REASON,
  SCRIPT_UNAVAILABLE_REASON,
  TRANSCRIPT_SHORTENED_REASON,
]);

const FAILED_SESSION_GAP =
  "working out the session failed: its agent, its parents and which messages are the user's are unknown";

/** What the prompt says is missing, one line each, without what its other
 *  sections already show. The error of a failed resolution stays in the audit. */
export function evidenceGaps(reasons: readonly string[]): string[] {
  return reasons.flatMap((reason) => {
    if (reason.startsWith(RESOLUTION_FAILED_REASON))
      return [FAILED_SESSION_GAP];
    return GAP_REASONS.has(reason) ? [reason] : [];
  });
}

/** Why the pending section does not show the action in full. */
export function pendingReasons({
  elidedOrTruncated,
  redactionHidesAction,
}: PendingSectionResult): string[] {
  return [
    ...(elidedOrTruncated ? [ACTION_CUT_REASON] : []),
    ...(redactionHidesAction ? [ACTION_HIDDEN_REASON] : []),
  ];
}

export function actionCompleteness(
  request: PermissionRequest,
  config: ReviewerConfig,
  actor: ActorResolution,
  actionPurpose: ActionPurpose,
  verifiedScript: VerifiedScriptEvidence | undefined,
): ActionCompleteness {
  const purposeOk = actionPurpose.source !== "unavailable";
  const reasons = [...actor.completeness.reasons];
  if (!purposeOk) reasons.push("action purpose unavailable");

  // Whether the action under review reached the rendered evidence in full
  // (no elided command middle, no truncated PENDING_PERMISSION section, no
  // part hidden by secret redaction). The engine's allow gate blocks
  // automatic approval when this is false.
  const pending = pendingPermissionSection(request, config);
  reasons.push(...pendingReasons(pending));
  const scriptUnavailable = verifiedScript?.status === "unavailable";
  if (scriptUnavailable) reasons.push(SCRIPT_UNAVAILABLE_REASON);
  return {
    purposeOk,
    actionEvidenceComplete:
      pending.actionEvidenceComplete && !scriptUnavailable,
    reasons,
  };
}
