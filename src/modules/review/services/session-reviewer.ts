import type { ReviewAttemptView } from "../../../kernel/review-attempt.ts";
import {
  MODEL_DEFAULT_VARIANT,
  type ReviewerConfig,
} from "../../../kernel/reviewer-config.ts";
import { withTimeout } from "../../../utils/with-timeout.ts";
import {
  isSystemOneReviewerModel,
  systemOneProviderFor,
} from "../../config/services/reviewer-model.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import type { ReviewerModelFacts } from "./model-window.ts";
import { fitReviewToWindow } from "./model-window.ts";
import {
  type ChosenReviewer,
  type ReviewAttempt,
  withChosenReviewer,
} from "./review-attempt.ts";

const MAX_SESSION_LOOKUP_MS = 10_000;

const SESSION_MODEL_UNKNOWN = `This session's model is not known, so nothing reviewed this request. Write a message in your session, or set "model" in ~/.config/opencode/permission-reviewer.jsonc and restart OpenCode.`;

export function sessionModelUnavailable(model: string): string {
  return `The session's model "${model}" is not available to the reviewer. If only this project sets it up, add it to your global OpenCode config.`;
}

function sessionModelSystemOneByProvider(model: string): string {
  return `The session's model "${model}" counts as a System One model, because systemOneProvider names its provider without modelIDs. Set systemOneProvider.modelIDs to limit it to the decision models and restart OpenCode.`;
}

function sessionModelSystemOneChat(model: string): string {
  return `The session's model "${model}" is a System One model, and only a chat model can review when the reviewer follows the session. Switch the session's model or set "model" in ~/.config/opencode/permission-reviewer.jsonc and restart OpenCode.`;
}

function countsAsSystemOneByProviderName(
  model: string,
  config: ReviewerConfig,
): boolean {
  return (
    config.systemOneProvider?.modelIDs === undefined &&
    systemOneProviderFor(model, config.systemOneProvider)?.provider.generic ===
      true
  );
}

/** A whole number, because Node's `AbortSignal.timeout` rejects fractions. */
export function sessionLookupTimeoutMs(
  attempt: Pick<ReviewAttemptView, "remainingMs">,
): number {
  return Math.max(
    1,
    Math.floor(Math.min(MAX_SESSION_LOOKUP_MS, attempt.remainingMs() / 4)),
  );
}

/** What the host does not report about the model stays as configured. */
export function fittedReviewer(
  chosen: ChosenReviewer,
  facts: Extract<ReviewerModelFacts, { listed: true }>,
): ChosenReviewer {
  const variant =
    facts.variants === undefined || facts.variants.includes(chosen.variant)
      ? chosen.variant
      : MODEL_DEFAULT_VARIANT;
  return {
    ...chosen,
    variant,
    outputFormat: facts.tools === false ? "text" : chosen.outputFormat,
  };
}

async function findSessionModel(
  attempt: ReviewAttempt,
  findModel: (signal: AbortSignal) => Promise<string | undefined>,
): Promise<string | undefined> {
  if (attempt.signal.aborted) throw attempt.signal.reason;
  const timeoutMs = sessionLookupTimeoutMs(attempt);
  const signal = AbortSignal.any([
    attempt.signal,
    AbortSignal.timeout(timeoutMs),
  ]);
  try {
    return await attempt.wait(withTimeout(findModel(signal), timeoutMs));
  } catch (error) {
    if (attempt.signal.aborted) throw error;
    return undefined;
  }
}

export interface SessionReviewPorts {
  findModel(signal: AbortSignal): Promise<string | undefined>;
  facts(model: string): Promise<ReviewerModelFacts | undefined>;
  chosen(): void;
}

export async function sessionReviewRefusal(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  attempt: ReviewAttempt,
  ports: SessionReviewPorts,
): Promise<string | undefined> {
  const model = await findSessionModel(attempt, ports.findModel);
  if (model === undefined) return SESSION_MODEL_UNKNOWN;
  const chosen: ChosenReviewer = {
    model,
    variant: config.variant,
    outputFormat: config.outputFormat,
  };
  const announceChosen = (): void => {
    try {
      ports.chosen();
    } catch {
      // Presenting the chosen model must not fail the review.
    }
  };
  attempt.reviewer = chosen;
  announceChosen();
  if (isSystemOneReviewerModel(model, config.systemOneProvider)) {
    return countsAsSystemOneByProviderName(model, config)
      ? sessionModelSystemOneByProvider(model)
      : sessionModelSystemOneChat(model);
  }
  let facts: ReviewerModelFacts | undefined;
  try {
    facts = await ports.facts(model);
  } catch {
    facts = undefined;
  }
  if (facts !== undefined && !facts.listed)
    return sessionModelUnavailable(model);
  const known = facts?.listed === true ? facts : undefined;
  if (known !== undefined) {
    const fitted = fittedReviewer(chosen, known);
    attempt.reviewer = fitted;
    if (fitted.variant !== chosen.variant) announceChosen();
  }
  return fitReviewToWindow(
    envelope,
    withChosenReviewer(config, attempt),
    async () => known,
  );
}
