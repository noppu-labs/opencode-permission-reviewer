// The V2 `permission.evaluate` hook: only an `ask` is reviewed; it is denied
// while the reviewer shuts down or has lost the host event stream, denied and
// audited at the concurrency limit of reviews, and otherwise awaited until its
// review, and the brake's question if it raised one, has ended. The plugin's
// own question is settled first. With model "session", requests that steer a
// session or an automation come next: they ask the user or are denied, also
// when the host allowed them, and get no review.
import { randomUUID } from "node:crypto";
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewAuditRecord } from "../../../modules/audit/models/audit-record.ts";
import { withBrakeForHost } from "../../../modules/config/models/config-emergency-brake.ts";
import { applyLive } from "../../../modules/config/models/live-keys.ts";
import { reviewBudgetMs } from "../../../modules/config/services/config.ts";
import { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";
import { reviewConfig, reviewConfigHash } from "./review-config.ts";
import type { AuditScope } from "./server-audit.ts";
import { settleOwnQuestion } from "./server-brake-registry.ts";
import { runReview } from "./server-review-run.ts";
import type { PendingReview, ReviewRun } from "./server-state.ts";
import { notify, type ServerRuntime } from "./server-status.ts";
import {
  asksForSteering,
  isSessionSteering,
  STEERING_ASK_MESSAGE,
  STEERING_DENY_MESSAGE,
} from "./session-steering.ts";

const MAX_PENDING_REVIEWS = 32;

/** Denies the evaluation when no review can enforce it; true when denied. */
function refusedUnavailable(
  server: ServerRuntime,
  input: PermissionEvaluation,
): boolean {
  if (!server.disposed && server.eventStreamHealthy) return false;
  input.effect = "deny";
  input.message = server.disposed
    ? "Reviewer is shutting down"
    : "Reviewer host event connection is unavailable";
  return true;
}

function overloadAuditRecord(
  scope: AuditScope,
  input: PermissionEvaluation,
  reviewID: string,
): ReviewAuditRecord {
  return {
    schemaVersion: 3,
    reviewID,
    requestID: reviewID,
    hostGeneration: "v2",
    hostVersion: scope.ctx.app.version,
    generation: scope.generation,
    directory: scope.directory,
    sessionID: input.sessionID,
    nativeAction: input.action,
    permission: input.action,
    outcome: "deny",
    reason: "Reviewer concurrency limit reached",
    timestamp: new Date().toISOString(),
    durationMs: 0,
    application: "evaluation-returned",
    decisionSource: "failure-safe",
  };
}

function refuseOverload(
  server: ServerRuntime,
  input: PermissionEvaluation,
): void {
  const reviewID = randomUUID();
  input.effect = "deny";
  input.message = "Reviewer concurrency limit reached";
  const audit = server.audit;
  if (audit)
    notify(server, () => audit(overloadAuditRecord(server, input, reviewID)));
}

/** The config a review falls back to when building it failed: the startup
 *  config with the live values last published, so a setting tightened since
 *  startup is not lost. A source that cannot report a value leaves the startup
 *  one. Never throws. */
function fallbackConfig(server: ServerRuntime): ReviewerConfig {
  let brake = server.config.emergencyBrake;
  try {
    brake = server.brakeSettings.current();
  } catch {
    // The startup brake settings stand in.
  }
  const base = withBrakeForHost(server.config, brake, server.canAskBrake);
  try {
    const last = server.liveSettings.lastPublished?.();
    return last ? applyLive(base, last) : base;
  } catch {
    return base;
  }
}

/** A failure to read the live settings fails the review safe, on the fallback
 *  config, instead of rejecting the hook. */
function buildReviewConfig(server: ServerRuntime): {
  config: ReviewerConfig;
  setupError?: unknown;
} {
  try {
    return { config: reviewConfig(server) };
  } catch (error) {
    return { config: fallbackConfig(server), setupError: error };
  }
}

function startReview(
  server: ServerRuntime,
  input: PermissionEvaluation,
): Promise<void> {
  const { config, setupError } = buildReviewConfig(server);
  const budget = reviewBudgetMs(config);
  const attempt = new ReviewAttempt(server.generation, budget);
  const pending: PendingReview = { attempt, sessionID: input.sessionID };
  server.requests.set(attempt.id, pending);
  const run: ReviewRun = {
    input,
    attempt,
    budget,
    config,
    configHash: reviewConfigHash(config),
    ...(setupError === undefined ? {} : { setupError }),
  };
  const work = runReview(server, run).finally(() => {
    attempt.close("cancelled");
    server.requests.delete(attempt.id);
  });
  pending.work = work;
  // The review has ended by then: an open question takes no review slot.
  return work.then(() => run.question);
}

/** The config a review would fall back to stands in when the live one cannot
 *  be read. */
function steeringConfig(server: ServerRuntime): ReviewerConfig {
  try {
    return reviewConfig(server);
  } catch {
    return fallbackConfig(server);
  }
}

function settleSteering(
  server: ServerRuntime,
  input: PermissionEvaluation,
): boolean {
  if (!isSessionSteering(input)) return false;
  const config = steeringConfig(server);
  if (!asksForSteering(config)) return false;
  if (input.effect !== "deny") {
    const denied = config.escalationMode === "deny";
    input.effect = denied ? "deny" : "ask";
    input.message = denied ? STEERING_DENY_MESSAGE : STEERING_ASK_MESSAGE;
  }
  return true;
}

async function evaluatePermission(
  server: ServerRuntime,
  input: PermissionEvaluation,
): Promise<void> {
  // Before the effect check: the brake's own question can arrive as allow.
  if (settleOwnQuestion(server, input)) return;
  if (settleSteering(server, input)) return;
  if (input.effect !== "ask") return;
  if (refusedUnavailable(server, input)) return;
  if (server.requests.size >= MAX_PENDING_REVIEWS) {
    refuseOverload(server, input);
    return;
  }
  await startReview(server, input);
}

export async function registerPermissionHook(
  server: ServerRuntime,
): Promise<void> {
  server.registrations.push(
    await server.ctx.permission.hook("evaluate", (input) =>
      evaluatePermission(server, input),
    ),
  );
}
