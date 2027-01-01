// The V2 `permission.evaluate` hook settles the plugin's own questions, the
// emergency brake's and a session change's, first, then reads the message
// another plugin left on the request and turns a steering request that arrives
// as `allow` into `ask`; a `deny` stays a `deny`. Only an `ask` is reviewed: it
// is denied while the reviewer shuts down or has lost the host event stream,
// denied and audited at the concurrency limit of reviews, and otherwise awaited
// until its review, and the question of the plugin it raised, has ended.
import { randomUUID } from "node:crypto";
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewAuditRecord } from "../../../modules/audit/models/audit-record.ts";
import { withBrakeForHost } from "../../../modules/config/models/config-emergency-brake.ts";
import { applyLive } from "../../../modules/config/models/live-keys.ts";
import { reviewBudgetMs } from "../../../modules/config/services/config.ts";
import { pluginMessageText } from "../../../modules/review/services/plugin-question-gate.ts";
import { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";
import { reviewConfig, reviewConfigHash } from "./review-config.ts";
import type { AuditScope } from "./server-audit.ts";
import { settleOwnQuestion } from "./server-brake-registry.ts";
import { runReview } from "./server-review-run.ts";
import type { PendingReview, ReviewRun } from "./server-state.ts";
import { notify, type ServerRuntime } from "./server-status.ts";
import { steeringOf } from "./session-steering.ts";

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

/** The message another plugin left on this question, read once before anything
 *  here can replace it, cleaned for display. A message that arrives on an
 *  `allow` belongs to that approval, so it is none. */
function otherPluginQuestion(input: PermissionEvaluation): string | undefined {
  return input.effect === "ask" ? pluginMessageText(input.message) : undefined;
}

function startReview(
  server: ServerRuntime,
  input: PermissionEvaluation,
  pluginQuestion: string | undefined,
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
    ...(pluginQuestion === undefined ? {} : { pluginQuestion }),
  };
  const work = runReview(server, run).finally(() => {
    attempt.close("cancelled");
    server.requests.delete(attempt.id);
  });
  pending.work = work;
  // The review has ended by then: an open question takes no review slot.
  return work.then(() => run.question);
}

async function evaluatePermission(
  server: ServerRuntime,
  input: PermissionEvaluation,
): Promise<void> {
  // Before the effect check: the plugin's own question can arrive as allow.
  if (settleOwnQuestion(server, input)) return;
  // Before the allow-to-ask below, so that a message an approval carries is not
  // taken for another plugin's question.
  const pluginQuestion = otherPluginQuestion(input);
  if (steeringOf(input) !== undefined && input.effect === "allow")
    input.effect = "ask";
  if (input.effect !== "ask") return;
  if (refusedUnavailable(server, input)) return;
  if (server.requests.size >= MAX_PENDING_REVIEWS) {
    refuseOverload(server, input);
    return;
  }
  await startReview(server, input, pluginQuestion);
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
