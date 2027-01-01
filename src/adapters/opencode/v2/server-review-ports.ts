// The review engine's ports for one V2 review: evidence collection through
// the host connection, the backend review and the attempt's liveness.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { HandoffInfo } from "../../../kernel/review-handoff.ts";
import { SESSION_MODEL } from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../../../modules/context/models/review-envelope.ts";
import {
  assembleEvidence,
  defaultEvidenceProviders,
} from "../../../modules/context/services/evidence-assembler.ts";
import type { NormalizedReviewRequest } from "../../../modules/review/models/contracts.ts";
import { mainSessionModel } from "../../../modules/review/services/main-session-model.ts";
import {
  fitReviewToWindow,
  type ReviewerModelFacts,
} from "../../../modules/review/services/model-window.ts";
import type { ReviewEnginePorts } from "../../../modules/review/services/review-engine.ts";
import { sessionReviewRefusal } from "../../../modules/review/services/session-reviewer.ts";
import { createServerUiStatus } from "../../../modules/status/services/ui-action-segments.ts";
import { createV2ContextReader } from "./context-reader.ts";
import type { V2HostApi } from "./host-api.ts";
import { reviewerVariant, shownReviewer } from "./server-review-outcome.ts";
import type { ReviewRun } from "./server-state.ts";
import { notify, publishStatus, type ServerRuntime } from "./server-status.ts";
import { createV2SessionModelReader } from "./session-model-reader.ts";

async function collectEvidence(
  server: ServerRuntime,
  run: ReviewRun,
  permission: NormalizedReviewRequest,
  client: V2HostApi,
): Promise<ReviewEnvelope> {
  const envelope = await assembleEvidence(
    permission.request,
    defaultEvidenceProviders(),
    {
      reader: createV2ContextReader(
        client,
        run.attempt.signal,
        server.userMessages,
      ),
      directory: server.directory,
      worktree: server.ctx.location.project.directory,
      config: run.config,
      ...(run.config.model === SESSION_MODEL
        ? {}
        : { scriptRegistry: server.scriptRegistry }),
      ...(server.askDecisions ? { askDecisions: server.askDecisions } : {}),
    },
  );
  run.envelope = envelope;
  envelope.actionEvidenceComplete =
    envelope.actionEvidenceComplete !== false &&
    permission.actionEvidenceComplete;
  if (permission.steering !== undefined)
    envelope.steering = permission.steering;
  if (run.pluginQuestion !== undefined)
    envelope.pluginQuestion = run.pluginQuestion;
  return envelope;
}

/** Keeps the first status's `emittedAt`, so a reloaded snapshot shows the total
 *  elapsed time across the hand-off. */
function publishHandoff(
  server: ServerRuntime,
  run: ReviewRun,
  request: PermissionRequest,
  handoff: HandoffInfo,
): void {
  const started = server.statuses.get(request.id)?.emittedAt;
  const status = createServerUiStatus(request, "reviewing", {
    model: handoff.to,
    variant: reviewerVariant(server, handoff.to, run.attempt),
    timeoutMs: run.budget,
    handoff,
    ...(started === undefined ? {} : { emittedAt: started }),
  });
  notify(server, () => publishStatus(server, status));
}

/** Keeps the first status's `emittedAt`, so the elapsed time does not start
 *  again. */
function publishChosen(
  server: ServerRuntime,
  run: ReviewRun,
  request: PermissionRequest,
): void {
  const started = server.statuses.get(request.id)?.emittedAt;
  const status = createServerUiStatus(request, "reviewing", {
    ...shownReviewer(server, run),
    timeoutMs: run.budget,
    ...(started === undefined ? {} : { emittedAt: started }),
  });
  notify(server, () => publishStatus(server, status));
}

export function reviewPorts(
  server: ServerRuntime,
  run: ReviewRun,
  permission: NormalizedReviewRequest,
  client: V2HostApi,
): ReviewEnginePorts {
  return {
    active: () => !server.disposed && run.attempt.active(server.generation),
    auxiliarySession: (id: string) => server.backend.owns(id),
    collect: () => collectEvidence(server, run, permission, client),
    refusal: async (envelope: ReviewEnvelope) => {
      const modelFacts = server.backend.modelFacts;
      if (run.config.model === SESSION_MODEL)
        return sessionReviewRefusal(envelope, run.config, run.attempt, {
          findModel: (signal: AbortSignal): Promise<string | undefined> =>
            mainSessionModel(
              createV2SessionModelReader(
                client,
                signal,
                server.knownStarts,
                async (id: string): Promise<boolean> =>
                  (await server.userMessages?.hasLoggedMessage(id)) ?? false,
              ),
              permission.request.sessionID,
            ),
          facts: (model: string): Promise<ReviewerModelFacts | undefined> =>
            modelFacts === undefined
              ? Promise.resolve(undefined)
              : modelFacts.call(server.backend, client, run.attempt, model),
          chosen: () => {
            try {
              publishChosen(server, run, permission.request);
            } catch {
              // Presenting the chosen model must not fail the review.
            }
          },
        });
      if (modelFacts === undefined) return undefined;
      return fitReviewToWindow(envelope, run.config, () =>
        modelFacts.call(server.backend, client, run.attempt, run.config.model),
      );
    },
    review: (evidence: ReviewEnvelope) =>
      server.backend.review(
        evidence,
        run.attempt,
        client,
        (handoff: HandoffInfo) =>
          publishHandoff(server, run, permission.request, handoff),
        { config: run.config },
      ),
    observe: () => {},
  };
}
