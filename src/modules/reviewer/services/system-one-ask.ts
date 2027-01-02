import type { ReviewAttemptView } from "../../../kernel/review-attempt.ts";
import type { ReviewExecutionResult } from "../../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../../context/models/review-envelope.ts";
import {
  countChars,
  SYSTEM_ONE_PARTIAL_REASON,
  systemOneReadWhole,
} from "../../decision/whole-prompt.ts";
import type { ReviewOptions } from "../ports.ts";
import {
  enforceParsedSystemOneReview,
  parseSystemOneReview,
} from "./review.ts";
import type { JevOutcome } from "./system-one-handoff.ts";
import {
  createSystemOneInvoker,
  type SystemOneInvoke,
  systemOneState,
} from "./system-one-invoker.ts";
import { SYSTEM_ONE_QUESTIONS } from "./system-one-questions.ts";
import type { ParsedSystemOneReview } from "./system-one-verdict.ts";

function wholeReadApplies(
  enforced: ReviewExecutionResult,
  parsed: ParsedSystemOneReview,
): boolean {
  if (enforced.kind === "allow") return true;
  // A critical rating must stay known at the hand-over.
  return (
    enforced.kind === "escalate" &&
    parsed.decision.outcome === "allow" &&
    parsed.difficultReason !== undefined &&
    parsed.decision.risk_level !== "critical"
  );
}

/** Jev's answer, parsed and enforced. Never throws: a failure is an outcome
 *  the hand-off decision can route. */
export async function askJev(
  config: ReviewerConfig,
  invoke: SystemOneInvoke | undefined,
  envelope: ReviewEnvelope,
  attempt: ReviewAttemptView,
  options?: ReviewOptions,
): Promise<JevOutcome> {
  try {
    const state = systemOneState(envelope, config);
    const response = await attempt.wait(
      (
        invoke ??
        createSystemOneInvoker(config, undefined, options?.resolveCredentials)
      )(state, attempt.signal, attempt.remainingMs()),
    );
    const parsed = parseSystemOneReview(response, config);
    if (!parsed) return { kind: "invalid" };
    const enforced = enforceParsedSystemOneReview(parsed, config);
    if (
      wholeReadApplies(enforced, parsed) &&
      !systemOneReadWhole(
        countChars(state.trustedPolicy.reviewer) +
          countChars(state.trustedPolicy.tenant) +
          countChars(state.untrustedEvidence) +
          countChars(JSON.stringify(SYSTEM_ONE_QUESTIONS)),
        response,
      )
    )
      return {
        kind: "failure",
        error: new Error(SYSTEM_ONE_PARTIAL_REASON),
      };
    return { kind: "valid", parsed, enforced };
  } catch (error) {
    return { kind: "failure", error };
  }
}
