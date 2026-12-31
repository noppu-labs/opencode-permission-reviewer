// A failed V2 review: a refused brake finding stays refused, an "ask" finding
// is still asked about unless the review came from a reviewer session or a
// check that may refuse it is missing, and otherwise the failure-safe
// disposition applies.
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { BrakeFinding } from "../../../modules/analysis/brake/brake-finding.ts";
import { applyEscalationDisposition } from "../../../modules/decision/escalation.ts";
import { formatFailureReason } from "../../../modules/decision/failure-reason.ts";
import {
  deny,
  uncheckedAsk,
} from "../../../modules/review/services/deterministic-results.ts";
import { REVIEWER_SESSION_REFUSAL } from "../../../modules/review/services/review-engine.ts";
import type { ReviewRun } from "./server-state.ts";
import type { ServerRuntime } from "./server-status.ts";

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

export function brakeRefusal(
  server: ServerRuntime,
  finding: BrakeFinding,
  sessionID: string,
): ReviewExecutionResult {
  return deny(
    server.backend.owns(sessionID) ? REVIEWER_SESSION_REFUSAL : finding.reason,
    true,
  );
}

export function settleFailedReview(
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
