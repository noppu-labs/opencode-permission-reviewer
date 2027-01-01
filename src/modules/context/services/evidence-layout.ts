// The reviewer evidence layout: the section order with PENDING_PERMISSION first, and the total evidence budget.

import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { REDIRECTED_FILES_CHARS } from "../../evidence/ssh/ssh-redirected-files.ts";
import type { ReviewEnvelope } from "../models/review-envelope.ts";
import {
  ASK_DECISIONS_CHARS,
  actorEvidenceSections,
  renderActionPurpose,
  renderPolicySummary,
} from "./evidence-sections.ts";
import { stableJson } from "./prompt-budget.ts";
import { sessionRequestSection } from "./session-request-section.ts";

/** The evidence sections in prompt order. `askDecisions` is the rendered
 *  USER_ASK_DECISIONS body; the section is omitted entirely when it is
 *  undefined: absence of ask decisions carries no signal for the reviewer (the
 *  transcript remains the fallback source). */
export function evidenceSections(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  pendingText: string,
  askDecisions: string | undefined,
): string[] {
  const canonicalIntent =
    envelope.intent !== undefined && envelope.lineage !== undefined;
  return [
    `PENDING_PERMISSION\n${pendingText}`,
    ...(envelope.steering === undefined
      ? []
      : [sessionRequestSection(envelope.steering)]),
    ...(envelope.verifiedScript === undefined
      ? []
      : [envelope.verifiedScript.text]),
    renderPolicySummary(envelope.policyTrace, config.maxPartChars * 2),
    `WORKING_DIRECTORY\n${envelope.directory}`,
    `WORKTREE\n${envelope.worktree}`,
    // Reserve the leading budget for the exact action before contextual sections.
    ...actorEvidenceSections(envelope, config),
    renderActionPurpose(
      envelope.actionPurpose,
      config.maxPartChars * 2,
      canonicalIntent,
    ),
    envelope.enrichment || "ACTION_ENRICHMENT\n<none />",
    `REPOSITORY_CONTEXT\n${stableJson(
      {
        trust: config.repositoryTrust,
        directory: envelope.directory,
        worktree: envelope.worktree,
      },
      config.maxPartChars * 2,
    )}`,
    `USER_INTENT_HISTORY\n${canonicalIntent ? "<see DIRECT_USER_INTENT />" : envelope.intentHistory || "<no user intent history available />"}`,
    ...(askDecisions === undefined
      ? []
      : [`USER_ASK_DECISIONS\n${askDecisions}`]),
    `RECENT_TRANSCRIPT\n${envelope.transcript || "<no transcript available />"}`,
  ];
}

/** What stays of a transcript next to a long command. */
export const transcriptFloor = (config: ReviewerConfig): number =>
  Math.min(4_000, config.maxContextChars);

/** The transcript budget left after the pending section grew by `growth`,
 *  which a normal reviewer sees twice, with a floor of 4,000 characters. */
export function transcriptChars(
  config: ReviewerConfig,
  growth: number,
): number {
  return Math.max(transcriptFloor(config), config.maxContextChars - 2 * growth);
}

export function evidenceBudget(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  growth = 0,
): number {
  return (
    config.maxContextChars +
    config.maxPartChars * 2 +
    config.maxEnrichmentChars +
    config.maxIntentChars +
    (envelope.verifiedScript?.status === "full"
      ? envelope.verifiedScript.text.length
      : 0) +
    // Set for every ssh with a redirected file, listed or only counted.
    (envelope.sshAudit.some(({ executesStdin }) => executesStdin !== undefined)
      ? REDIRECTED_FILES_CHARS
      : 0) +
    (envelope.askDecisions !== undefined && envelope.askDecisions.length > 0
      ? ASK_DECISIONS_CHARS
      : 0) +
    growth -
    (config.maxContextChars - transcriptChars(config, growth))
  );
}
