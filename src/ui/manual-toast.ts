// The toast a manual outcome raises: title, variant and lead sentence follow
// how the review ended, then the reason.
import { SESSION_MODEL } from "../kernel/reviewer-config.ts";
import { failureKind } from "../modules/status/models/failure-kind.ts";
import type { ReviewUiStatus } from "../modules/status/models/ui-protocol.ts";
import { PLUGIN_MESSAGE_PREFIX } from "../modules/status/services/plugin-message.ts";
import {
  handoffCause,
  modelLabel,
  sentenceModelLabel,
  shortModelName,
} from "./attribution.ts";

export interface ManualToast {
  variant: "warning" | "error";
  title: string;
  message: string;
  duration?: number;
}

const NO_TIME_LEAD = "No review time left for";
const GENERIC_REVIEWER = "the reasoning reviewer";
/** `budgetExhaustedResult`'s reason (`src/modules/reviewer/services/system-one-budget.ts`):
 *  "<lead> after <cause>: <budget sentence> <Jev reason>". */
const BUDGET_REASON =
  /^No review time left for the reasoning reviewer after (.+?): ([\s\S]*)$/;

const warning = (message: string): ManualToast => ({
  variant: "warning",
  title: "Manual review required",
  message,
});

const withReason = (lead: string, reason: string | undefined): string =>
  reason ? `${lead} ${reason}` : lead;

/** Without a hand-off, `status.model` is the reasoning reviewer on these
 *  resolutions. */
const reasoningModel = (status: ReviewUiStatus): string =>
  sentenceModelLabel(status.handoff?.to ?? status.model);

const shortReviewerName = (model: string): string =>
  model === SESSION_MODEL ? modelLabel(model) : shortModelName(model);

function unavailable(status: ReviewUiStatus): ManualToast {
  const kind = failureKind(status.reason ?? "");
  const failed = kind === undefined ? "failed" : `failed (${kind})`;
  return {
    variant: "error",
    title: "Reasoning reviewer unavailable",
    message: withReason(
      `${reasoningModel(status)} ${failed}. This permission needs your approval.`,
      status.reason,
    ),
  };
}

/** The engine's reason repeats the lead, so it is reshaped rather than
 *  appended to. */
function noTimeLeft(
  status: ReviewUiStatus,
  reviewer: string | undefined,
): string {
  const { handoff, reason } = status;
  const parts = reason === undefined ? null : BUDGET_REASON.exec(reason);
  if (handoff !== undefined)
    return withReason(
      `${NO_TIME_LEAD} ${shortReviewerName(handoff.to) || GENERIC_REVIEWER} after System One (${handoffCause(handoff)}).`,
      parts === null ? reason : parts[2],
    );
  if (reason === undefined)
    return `${NO_TIME_LEAD} ${GENERIC_REVIEWER} after System One.`;
  if (parts === null) return reason;
  const name = shortReviewerName(reviewer ?? "") || GENERIC_REVIEWER;
  return `${NO_TIME_LEAD} ${name} after System One (${parts[1]}). ${parts[2]}`;
}

/** `fallback` stands in for a missing reason on a `reasoning-escalated` or
 *  plain manual toast; `reasoningReviewer` names the configured reasoning
 *  model for a review that ran out of time before the hand-off. */
export function manualToast(
  status: ReviewUiStatus,
  fallback: string,
  reasoningReviewer?: string,
): ManualToast {
  let toast: ManualToast;
  switch (status.resolution) {
    case "reasoning-escalated":
      toast = warning(
        `${reasoningModel(status)} reviewed this after System One; it needs your approval: ${status.reason ?? fallback}`,
      );
      break;
    case "reasoning-unavailable":
      toast = unavailable(status);
      break;
    case "budget-exhausted":
      toast = warning(noTimeLeft(status, reasoningReviewer));
      break;
    case "brake-question":
      toast = {
        variant: "warning",
        title: "Emergency brake: your decision",
        message: status.reason ?? fallback,
        duration: 30_000,
      };
      break;
    case "session-question":
      toast = {
        variant: "warning",
        title: "Session change: your decision",
        message: status.reason ?? fallback,
        duration: 30_000,
      };
      break;
    case "plugin-question":
      toast = {
        variant: "warning",
        title: "Another plugin asks: your decision",
        message: status.reason ?? fallback,
        duration: 30_000,
      };
      break;
    default:
      toast = warning(status.reason ?? fallback);
  }
  if (status.pluginMessage === undefined) return toast;
  return {
    ...toast,
    message: `${toast.message}${PLUGIN_MESSAGE_PREFIX}${status.pluginMessage}`,
    duration: 30_000,
  };
}
