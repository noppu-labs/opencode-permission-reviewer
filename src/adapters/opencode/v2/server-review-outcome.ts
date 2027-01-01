// The end of a V2 review: the failure-safe overrides for a changed or
// cancelled action, the permission effect the hook returns, and the UI status
// and audit record queued after it.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import { noModelReason } from "../../../modules/config/services/startup-reasons.ts";
import {
  pluginMessageText,
  shownPluginMessage,
} from "../../../modules/review/services/plugin-question-gate.ts";
import { withChosenReviewer } from "../../../modules/review/services/review-attempt.ts";
import {
  NO_REVIEWER,
  type ReviewUiStatus,
} from "../../../modules/status/models/ui-protocol.ts";
import { joinPluginMessage } from "../../../modules/status/services/plugin-message.ts";
import { createServerUiStatus } from "../../../modules/status/services/ui-action-segments.ts";
import {
  decidedByField,
  statusRouting,
} from "../../../modules/status/services/ui-status-routing.ts";
import { reviewAuditRecord } from "./server-audit.ts";
import { snapshotAction } from "./server-events.ts";
import type { ReviewRun, ServerState } from "./server-state.ts";
import { notify, publishStatus, type ServerRuntime } from "./server-status.ts";

/** A failure-safe denial that keeps the replaced result's System One scores. */
function failureSafeDeny(
  reason: string,
  result: ReviewExecutionResult,
): ReviewExecutionResult {
  return {
    kind: "deny",
    reason,
    decisionSource: "failure-safe",
    ...(result.systemOne === undefined ? {} : { systemOne: result.systemOne }),
  };
}

/** Why the pending action is not the reviewed one any more; undefined while it
 *  still is. */
export function changedActionReason(
  state: Pick<ServerState, "tools">,
  run: ReviewRun,
): string | undefined {
  try {
    return run.actionSnapshot !== undefined &&
      snapshotAction(state, run.input) !== run.actionSnapshot
      ? "Pending action changed during its review"
      : undefined;
  } catch {
    return "Pending action could not be revalidated";
  }
}

export function isBrakeQuestion(result: ReviewExecutionResult): boolean {
  return result.kind === "escalate" && result.resolution === "brake-question";
}

export function isSessionQuestion(result: ReviewExecutionResult): boolean {
  return result.kind === "escalate" && result.resolution === "session-question";
}

/** The plugin's own question counts as a refusal until the user has said yes. */
function hostEffect(
  result: ReviewExecutionResult,
): ReviewRun["input"]["effect"] {
  if (result.kind === "allow") return "allow";
  return result.kind === "deny" ||
    isBrakeQuestion(result) ||
    isSessionQuestion(result)
    ? "deny"
    : "ask";
}

function finalPhase(
  kind: ReviewExecutionResult["kind"],
): ReviewUiStatus["phase"] {
  if (kind === "allow") return "approved";
  return kind === "deny" ? "denied" : "manual";
}

/** The variant for `reviewerModel` (the deciding model on a result, the
 *  hand-off target on a hand-off status): the escalation reviewer's when it is
 *  not the configured model. */
export function reviewerVariant(
  {
    config,
    systemOneReviewer,
  }: Pick<ServerState, "config" | "systemOneReviewer">,
  reviewerModel: string | undefined,
  attempt?: Pick<ReviewRun["attempt"], "reviewer">,
): string {
  const review =
    attempt === undefined ? config : withChosenReviewer(config, attempt);
  if (reviewerModel && reviewerModel !== review.model)
    return review.escalationReviewer?.variant ?? review.variant;
  return systemOneReviewer ? "system-one" : review.variant;
}

export function shownReviewer(
  server: Pick<ServerState, "config" | "systemOneReviewer">,
  run: Pick<ReviewRun, "config" | "attempt">,
  reviewerModel?: string,
): Pick<ReviewUiStatus, "model" | "variant"> {
  const config = withChosenReviewer(run.config, run.attempt);
  if (reviewerModel === undefined && noModelReason(config) !== undefined)
    return NO_REVIEWER;
  return {
    model: reviewerModel ?? config.model,
    variant: reviewerVariant(server, reviewerModel, run.attempt),
  };
}

function finalStatus(
  server: ServerRuntime,
  run: ReviewRun,
  request: PermissionRequest,
  result: ReviewExecutionResult,
  pluginMessage: string | undefined,
): ReviewUiStatus {
  const config = withChosenReviewer(run.config, run.attempt);
  return createServerUiStatus(request, finalPhase(result.kind), {
    ...shownReviewer(server, run, result.reviewerModel),
    timeoutMs: run.budget,
    reason: result.reason,
    pluginMessage,
    ...(result.decision ? { decision: result.decision } : {}),
    ...statusRouting(result, config),
    ...decidedByField(result, config),
  });
}

function queueReport(
  server: ServerRuntime,
  run: ReviewRun,
  result: ReviewExecutionResult,
  active: boolean,
  pluginMessage: string | undefined,
  reason: string,
): void {
  const { normalized } = run;
  if (normalized)
    notify(server, () =>
      publishStatus(
        server,
        finalStatus(server, run, normalized.request, result, pluginMessage),
      ),
    );
  const audit = server.audit;
  if (audit)
    notify(server, () =>
      audit(reviewAuditRecord(server, run, result, active, reason)),
    );
}

/** Applies the review's result to the hook's input and queues its report.
 *  Returns the result it applied. */
export function finishReview(
  server: ServerRuntime,
  run: ReviewRun,
  reviewed: ReviewExecutionResult,
): ReviewExecutionResult {
  const changed = changedActionReason(server, run);
  let result =
    changed === undefined ? reviewed : failureSafeDeny(changed, reviewed);
  const active = !server.disposed && run.attempt.active(server.generation);
  if (!active)
    result = failureSafeDeny(
      "Review was cancelled or its total deadline expired",
      result,
    );
  const pluginMessage = shownPluginMessage(result, run.pluginQuestion);
  const message = joinPluginMessage(result.reason, pluginMessage);
  // The hook owns this evaluation; there is no published permission ID to reply to.
  run.input.effect = hostEffect(result);
  if (
    run.input.effect === "allow" &&
    run.envelope?.actionEvidenceComplete !== false
  )
    server.scriptRegistry.rememberApproved(
      run.envelope?.verifiedScript,
      result.decision,
    );
  if (run.input.effect === "allow") {
    // OpenCode or a later plugin can still ask after our approval and show this message.
    const cleaned = pluginMessageText(run.input.message);
    delete run.input.message;
    if (cleaned !== undefined) run.input.message = cleaned;
  } else run.input.message = message;
  run.attempt.close("finished");
  // No awaited I/O between the terminal mutation and returning the hook.
  // Presentation and audit cannot extend the window for a stale approval.
  queueReport(server, run, result, active, pluginMessage, message);
  return result;
}
