// One V2 permission review from the pending action to the engine's result. A
// refused finding ends it before the session lookup and the host connection. A
// failure uses the failure-safe disposition unless the brake has found
// something; see `settleFailedReview`.

import {
  type EmergencyBrakeSettings,
  withoutAsk,
} from "../../../kernel/emergency-brake-settings.ts";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import {
  type BrakeFinding,
  brakeFinding,
} from "../../../modules/analysis/brake/brake-finding.ts";
import { applyEscalationDisposition } from "../../../modules/decision/escalation.ts";
import { formatFailureReason } from "../../../modules/decision/failure-reason.ts";
import type { NormalizedReviewRequest } from "../../../modules/review/models/contracts.ts";
import {
  deny,
  uncheckedAsk,
} from "../../../modules/review/services/deterministic-results.ts";
import {
  evaluateReview,
  REVIEWER_SESSION_REFUSAL,
} from "../../../modules/review/services/review-engine.ts";
import { createServerUiStatus } from "../../../modules/status/services/ui-action-segments.ts";
import { normalizeV2Permission } from "./permission-codec.ts";
import { askBrakeQuestion, PARTIAL_COMMAND } from "./server-brake-question.ts";
import { exactToolInput, snapshotAction } from "./server-events.ts";
import {
  finishReview,
  isBrakeQuestion,
  shownReviewer,
} from "./server-review-outcome.ts";
import { reviewPorts } from "./server-review-ports.ts";
import type { ReviewRun } from "./server-state.ts";
import { publishStatus, type ServerRuntime } from "./server-status.ts";

/** Snapshots and normalises the pending action with its exact tool input. */
function beginReview(
  server: ServerRuntime,
  run: ReviewRun,
): NormalizedReviewRequest {
  const { input } = run;
  const exact = exactToolInput(server, input);
  run.actionSnapshot = snapshotAction(server, input, exact);
  if (run.actionSnapshot.length > 1_000_000)
    throw new Error("Pending action exceeds the evidence size limit");
  const permission = normalizeV2Permission(
    input,
    {
      reviewID: run.attempt.id,
      generation: server.generation,
      directory: server.directory,
      hostVersion: server.ctx.app.version,
    },
    exact,
  );
  run.normalized = permission;
  return permission;
}

function failureSafeEscalation(
  run: ReviewRun,
  error: unknown,
): ReviewExecutionResult {
  return applyEscalationDisposition(
    {
      kind: "escalate",
      reason: formatFailureReason("permission review hook", error),
      decisionSource: "failure-safe",
    },
    run.config,
    "general",
  );
}

/** The tool calls of a code automation's run belong to no message. OpenCode
 *  gives them the ID `msg_<automation ID>_<run>`; in the ID of a model's
 *  message a hexadecimal time follows the `msg_`. */
const AUTOMATION_MESSAGE = /^msg_aut_/;

/** Whether nobody watches: the request creates an automation and stands for
 *  its later runs, or it comes from the run of a code automation. */
function isUnattended({ input }: ReviewRun): boolean {
  return (
    input.metadata?.unattended === true ||
    AUTOMATION_MESSAGE.test(input.source?.messageID ?? "")
  );
}

/** One yes must not cover runs nobody sees, so "ask" counts as on for them. */
function brakeSettings(run: ReviewRun): EmergencyBrakeSettings {
  const { emergencyBrake } = run.config;
  return isUnattended(run) ? withoutAsk(emergencyBrake) : emergencyBrake;
}

function brakeRefusal(
  server: ServerRuntime,
  finding: BrakeFinding,
  sessionID: string,
): ReviewExecutionResult {
  return deny(
    server.backend.owns(sessionID) ? REVIEWER_SESSION_REFUSAL : finding.reason,
    true,
  );
}

/** The result of a review that failed. A refused finding stays refused; an
 *  "ask" finding is still asked about, except from a reviewer session or when
 *  a check that may refuse it is missing. */
function settleFailedReview(
  server: ServerRuntime,
  run: ReviewRun,
  finding: BrakeFinding | undefined,
  error: unknown,
): ReviewExecutionResult {
  if (finding !== undefined) {
    const { sessionID } = run.input;
    const request = run.normalized?.request;
    return finding.action === "deny" ||
      request === undefined ||
      server.backend.owns(sessionID)
      ? brakeRefusal(server, finding, sessionID)
      : uncheckedAsk(finding, request, run.config);
  }
  // Nothing was judged without the live settings: no status is published, and
  // the audit record has no fingerprint.
  if (run.setupError !== undefined) delete run.normalized;
  return failureSafeEscalation(run, error);
}

async function reviewPermission(
  server: ServerRuntime,
  run: ReviewRun,
  permission: NormalizedReviewRequest,
  finding: BrakeFinding | undefined,
): Promise<ReviewExecutionResult> {
  const { input, attempt } = run;
  if (finding?.action !== "deny" && run.setupError !== undefined)
    throw run.setupError;
  await publishStatus(
    server,
    createServerUiStatus(permission.request, "reviewing", {
      ...shownReviewer(server, run),
      timeoutMs: run.budget,
    }),
  );
  if (finding?.action === "deny")
    return brakeRefusal(server, finding, input.sessionID);
  const session = await attempt.wait(
    server.ctx.session.get({ sessionID: input.sessionID }),
  );
  if (session.location.directory !== server.directory)
    throw new Error("Permission belongs to another location");
  const client = await attempt
    .wait(
      server.services.connect(
        server.ctx,
        server.directory,
        server.identity,
        server.ctx.app.version,
        attempt.signal,
      ),
    )
    .catch((error: unknown) => {
      server.connectionState = "failed";
      throw error;
    });
  server.connectionState = "verified";
  return attempt.wait(
    evaluateReview(
      permission.request,
      run.config,
      reviewPorts(server, run, permission, client),
      () => finding,
    ),
  );
}

export async function runReview(
  server: ServerRuntime,
  run: ReviewRun,
): Promise<void> {
  let finding: BrakeFinding | undefined;
  let result: ReviewExecutionResult;
  try {
    const permission = beginReview(server, run);
    // Before the session lookup and the connection: a refused finding ends the
    // review without them and stays a refusal if one fails.
    finding = brakeFinding(permission.request, brakeSettings(run));
    result = await reviewPermission(server, run, permission, finding);
  } catch (error) {
    result = settleFailedReview(server, run, finding, run.setupError ?? error);
  }
  const partial = run.normalized?.actionEvidenceComplete !== true;
  if (isBrakeQuestion(result) && partial)
    result = { ...result, reason: `${PARTIAL_COMMAND} ${result.reason}` };
  const applied = finishReview(server, run, result);
  if (isBrakeQuestion(applied))
    run.question = askBrakeQuestion(server, run, applied.reason);
}
