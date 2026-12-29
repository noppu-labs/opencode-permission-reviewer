import type { ReviewAttemptView } from "../../../kernel/review-attempt.ts";
import type {
  OnHandoff,
  ReasoningHandoff,
} from "../../../kernel/review-handoff.ts";
import type {
  ReviewExecutionResult,
  SystemOneScores,
} from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { resolveSystemOneRouting } from "../../config/services/system-one-routing.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import { announceHandoff } from "../../status/services/ui-status-routing.ts";
import { budgetExhaustedResult } from "./system-one-budget.ts";
import {
  handoffBlock,
  handoffTrigger,
  type JevOutcome,
  jevCriticalHolds,
} from "./system-one-handoff.ts";
import {
  finalJevResult,
  handoffReason,
  jevResult,
  jevScores,
  reasoningFailureResult,
  reasoningResult,
} from "./system-one-results.ts";

export type ReasoningEscalation<
  Attempt extends ReviewAttemptView = ReviewAttemptView,
> = (
  envelope: ReviewEnvelope,
  attempt: Attempt,
) => Promise<ReviewExecutionResult>;

/** The single hand-off decision: Jev's own result, or one reasoning review. */
export async function route<Attempt extends ReviewAttemptView>(
  config: ReviewerConfig,
  escalationModel: string | undefined,
  jev: JevOutcome,
  envelope: ReviewEnvelope,
  attempt: Attempt,
  escalation: ReasoningEscalation<Attempt> | undefined,
  onHandoff: OnHandoff | undefined,
): Promise<ReviewExecutionResult> {
  const own = jevResult(jev, config);
  const routing = resolveSystemOneRouting(config);
  const trigger = handoffTrigger(jev, routing);
  const model = escalationModel;
  if (trigger === undefined || !escalation || !model)
    return finalJevResult(own, config);
  const block = handoffBlock(attempt);
  // Both hosts reject an inactive attempt's result in `attempt.wait`, so Jev's
  // own result here is never applied.
  if (block === "inactive") return finalJevResult(own, config);
  if (block === "budget-exhausted")
    return budgetExhaustedResult(own, trigger, attempt.remainingMs(), config);
  const handoff: ReasoningHandoff = {
    model,
    jevCritical: jevCriticalHolds(jev, trigger, routing),
    allowStrictness: config.reasoningReviewerAllowStrictness,
    escalatedFrom: {
      model: config.model,
      reason: handoffReason(jev, own),
      trigger,
    },
  };
  announceHandoff(onHandoff, handoff);
  return handOff(
    config,
    envelope,
    attempt,
    escalation,
    handoff,
    jevScores(jev),
  );
}

async function handOff<Attempt extends ReviewAttemptView>(
  config: ReviewerConfig,
  envelope: ReviewEnvelope,
  attempt: Attempt,
  escalation: ReasoningEscalation<Attempt>,
  handoff: ReasoningHandoff,
  systemOne: SystemOneScores | undefined,
): Promise<ReviewExecutionResult> {
  try {
    return reasoningResult(
      await escalation(envelope, attempt),
      handoff,
      systemOne,
    );
  } catch (error) {
    return reasoningFailureResult(config, error, handoff, systemOne);
  }
}
