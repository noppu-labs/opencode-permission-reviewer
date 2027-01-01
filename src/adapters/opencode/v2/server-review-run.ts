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
import type { NormalizedReviewRequest } from "../../../modules/review/models/contracts.ts";
import { shownPluginMessage } from "../../../modules/review/services/plugin-question-gate.ts";
import { evaluateReview } from "../../../modules/review/services/review-engine.ts";
import { createServerUiStatus } from "../../../modules/status/services/ui-action-segments.ts";
import { normalizeV2Permission } from "./permission-codec.ts";
import {
  denyFailedAutomationReview,
  isUnattended,
} from "./server-automation-run.ts";
import { askBrakeQuestion, PARTIAL_COMMAND } from "./server-brake-question.ts";
import { exactToolInput, snapshotAction } from "./server-events.ts";
import {
  askPluginQuestion,
  asOwnPluginQuestion,
} from "./server-plugin-question.ts";
import {
  isBrakeQuestion,
  isPluginQuestion,
  isSessionQuestion,
} from "./server-question-kind.ts";
import { brakeRefusal, settleFailedReview } from "./server-review-failure.ts";
import { finishReview, shownReviewer } from "./server-review-outcome.ts";
import { reviewPorts } from "./server-review-ports.ts";
import {
  askSessionQuestion,
  withSessionQuestion,
} from "./server-session-question.ts";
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

/** One yes must not cover runs nobody sees, so "ask" counts as on for them. */
function brakeSettings(run: ReviewRun): EmergencyBrakeSettings {
  const { emergencyBrake } = run.config;
  return isUnattended(run) ? withoutAsk(emergencyBrake) : emergencyBrake;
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
  result = denyFailedAutomationReview(run, result);
  result = withSessionQuestion(server, run, result);
  result = asOwnPluginQuestion(server, run, result);
  const partial = run.normalized?.actionEvidenceComplete !== true;
  if (isBrakeQuestion(result) && partial)
    result = { ...result, reason: `${PARTIAL_COMMAND} ${result.reason}` };
  const applied = finishReview(server, run, result);
  const pluginMessage = shownPluginMessage(applied, run.pluginQuestion);
  if (isBrakeQuestion(applied))
    run.question = askBrakeQuestion(server, run, applied.reason, pluginMessage);
  else if (isSessionQuestion(applied))
    run.question = askSessionQuestion(
      server,
      run,
      applied.reason,
      pluginMessage,
    );
  else if (isPluginQuestion(applied))
    run.question = askPluginQuestion(
      server,
      run,
      applied.reason,
      pluginMessage,
    );
}
