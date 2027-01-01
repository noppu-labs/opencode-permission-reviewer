// One request's review inside its attempt: the reviewing phase, evidence
// collection with its audit bridge, the engine and model call, then the
// disposition and the approved-script memory.

import { withoutAsk } from "../../../kernel/emergency-brake-settings.ts";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { HandoffInfo } from "../../../kernel/review-handoff.ts";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import { SESSION_MODEL } from "../../../kernel/reviewer-config.ts";
import { invariant } from "../../../utils/invariant.ts";
import { brakeFinding } from "../../analysis/brake/brake-finding.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import { assembleEvidence } from "../../context/services/evidence-assembler.ts";
import { rememberEvidence } from "./attempt-evidence.ts";
import { ATTEMPT_REGISTERED } from "./audit-record/review-coordinator-support.ts";
import {
  type CoordinatorState,
  isSuperseded,
  supersedeResult,
} from "./coordinator-state.ts";
import { fitReviewToWindow, type ReviewerModelFacts } from "./model-window.ts";
import { applyDisposition } from "./review-disposition.ts";
import { evaluateReview } from "./review-engine.ts";
import { publishHandoffStatus, publishReviewStatus } from "./review-status.ts";
import { sessionReviewRefusal } from "./session-reviewer.ts";

export async function processRequest(
  state: CoordinatorState,
  request: PermissionRequest,
): Promise<ReviewExecutionResult> {
  const attempt = state.attempts.get(request.id);
  invariant(attempt, ATTEMPT_REGISTERED);
  await publishReviewStatus(state, request, "reviewing");
  const result = await evaluateReview(
    request,
    state.config,
    {
      collect: (pending: PermissionRequest) => collectEnvelope(state, pending),
      refusal: async (envelope: ReviewEnvelope) => {
        const modelFacts = state.backend.modelFacts;
        if (state.config.model === SESSION_MODEL)
          return sessionReviewRefusal(envelope, state.config, attempt, {
            findModel: (signal: AbortSignal): Promise<string | undefined> =>
              state.host.sessionModel === undefined
                ? Promise.resolve(undefined)
                : state.host.sessionModel(envelope.request.sessionID, signal),
            facts: (model: string): Promise<ReviewerModelFacts | undefined> =>
              modelFacts === undefined
                ? Promise.resolve(undefined)
                : modelFacts.call(state.backend, attempt, model),
            chosen: () => {
              void publishReviewStatus(state, request, "reviewing").catch(
                () => {},
              );
            },
          });
        if (modelFacts === undefined) return undefined;
        return fitReviewToWindow(envelope, state.config, () =>
          modelFacts.call(state.backend, attempt, state.config.model),
        );
      },
      review: (envelope: ReviewEnvelope) => runReviewer(state, envelope),
      active: () => attempt.active() && !isSuperseded(state, request),
      auxiliarySession: (sessionID: string) => state.backend.owns(sessionID),
      observe: (envelope: ReviewEnvelope) => {
        if (envelope.policyTrace !== undefined) {
          rememberEvidence(state.attempts, request.id, {
            policyTrace: envelope.policyTrace,
          });
        }
      },
    },
    () => brakeFinding(request, withoutAsk(state.config.emergencyBrake)),
  );
  if (!attempt.active()) return supersedeResult();
  const applied = await applyDisposition(state, request, result);
  if (applied.kind === "allow")
    state.scriptRegistry.rememberApproved(
      state.attempts.get(request.id)?.evidence.verifiedScript,
      applied.decision,
    );
  return applied;
}

async function collectEnvelope(
  state: CoordinatorState,
  request: PermissionRequest,
): Promise<ReviewEnvelope> {
  const envelope = await assembleEvidence(request, state.providers, {
    reader: state.host.createContextReader(
      state.attempts.get(request.id)?.signal,
    ),
    directory: state.ctx.directory,
    worktree: state.ctx.worktree,
    config: state.config,
    ...(state.config.model === SESSION_MODEL
      ? {}
      : { scriptRegistry: state.scriptRegistry }),
    ...(state.askDecisions === undefined
      ? {}
      : { askDecisions: state.askDecisions }),
  });
  if (!state.attempts.get(request.id)?.active()) return envelope;
  // Bridge the ssh audit summary from the envelope to the audit record. The
  // envelope carries sshAudit for the reviewer prompt; the audit is written
  // after the model call and reads the per-request bridge so both the success
  // and the error-path audits observe the same ssh summary.
  rememberEvidence(state.attempts, request.id, { sshAudit: envelope.sshAudit });
  if (envelope.actor !== undefined)
    rememberEvidence(state.attempts, request.id, { actor: envelope.actor });
  if (envelope.capability !== undefined) {
    rememberEvidence(state.attempts, request.id, {
      capability: envelope.capability,
    });
  }
  if (envelope.timings !== undefined)
    rememberEvidence(state.attempts, request.id, { timings: envelope.timings });
  if (envelope.evidenceCompleteness !== undefined) {
    rememberEvidence(state.attempts, request.id, {
      evidenceCompleteness: envelope.evidenceCompleteness,
    });
  }
  if (envelope.verifiedScript !== undefined)
    rememberEvidence(state.attempts, request.id, {
      verifiedScript: envelope.verifiedScript,
    });
  if (envelope.askDecisions !== undefined && envelope.askDecisions.length > 0) {
    rememberEvidence(state.attempts, request.id, {
      askDecisions: envelope.askDecisions,
    });
  }
  return envelope;
}

function runReviewer(
  state: CoordinatorState,
  envelope: ReviewEnvelope,
): Promise<ReviewExecutionResult> {
  const attempt = state.attempts.get(envelope.request.id);
  invariant(attempt, ATTEMPT_REGISTERED);
  return state.backend.review(envelope, attempt, (handoff: HandoffInfo) =>
    publishHandoffStatus(state, envelope.request, handoff),
  );
}
