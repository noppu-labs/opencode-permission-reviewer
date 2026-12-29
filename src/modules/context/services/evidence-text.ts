// The evidence as one text: with the whole long command where it fits beside everything but old messages, else with the usual section.

import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import type { ReviewEnvelope } from "../models/review-envelope.ts";
import { pendingReasons } from "./evidence-completeness.ts";
import {
  evidenceBudget,
  evidenceSections,
  transcriptFloor,
} from "./evidence-layout.ts";
import { renderAskDecisions } from "./evidence-sections.ts";
import {
  type PendingSectionResult,
  pendingPermissionSection,
  usualPendingSection,
} from "./pending-permission.ts";
import { truncate, truncateKeepEnd } from "./prompt-budget.ts";

/** The evidence with the whole command: only the transcript is cut, down to its
 *  newest 4,000 characters. Undefined when that is still too long, or when
 *  redaction hides or changes the start of the transcript. */
function wideEvidence(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  pending: PendingSectionResult,
  askDecisions: string | undefined,
): string | undefined {
  const sections = evidenceSections(
    envelope,
    config,
    pending.text,
    askDecisions,
  );
  const transcript = sections.pop() ?? "";
  const label = transcript.slice(0, transcript.indexOf("\n") + 1);
  // Redact everything before the cut: a key is hidden only as long as its
  // header is there, and that may stand in the part to cut or further up.
  const whole = redactSecrets([...sections, transcript].join("\n\n"));
  const before = redactSecrets([...sections, label].join("\n\n"));
  if (!before.endsWith(label) || !whole.startsWith(before)) return;
  const room = evidenceBudget(envelope, config, pending.growth);
  const text =
    before +
    truncateKeepEnd(
      whole.slice(before.length),
      Math.max(room - before.length, transcriptFloor(config)),
    );
  return text.length > evidenceBudget(envelope, config) + pending.growth
    ? undefined
    : text;
}

/** The usual section where the whole command does not fit with the rest of the
 *  evidence. The envelope was made for the whole command, so the reason that
 *  the action is cut is added here. */
function withUsualSection(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): { envelope: ReviewEnvelope; pending: PendingSectionResult } {
  const pending = usualPendingSection(envelope.request, config);
  const completeness = envelope.evidenceCompleteness;
  if (completeness === undefined) return { envelope, pending };
  const reasons = [...completeness.reasons, ...pendingReasons(pending)];
  return {
    envelope: {
      ...envelope,
      evidenceCompleteness: { ...completeness, reasons },
    },
    pending,
  };
}

function usualEvidence(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  pending: PendingSectionResult,
  askDecisions: string | undefined,
): string {
  return truncate(
    evidenceSections(envelope, config, pending.text, askDecisions).join("\n\n"),
    evidenceBudget(envelope, config),
  );
}

/** The evidence text and the pending section in it. */
export function evidenceText(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): { text: string; pending: PendingSectionResult } {
  const askDecisions = renderAskDecisions(envelope.askDecisions);
  const first = pendingPermissionSection(envelope.request, config);
  if (!first.wide)
    return {
      text: usualEvidence(envelope, config, first, askDecisions),
      pending: first,
    };
  const wide = wideEvidence(envelope, config, first, askDecisions);
  if (wide !== undefined) return { text: wide, pending: first };
  const { envelope: shown, pending } = withUsualSection(envelope, config);
  return { text: usualEvidence(shown, config, pending, askDecisions), pending };
}
