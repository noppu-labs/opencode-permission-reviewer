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
import { truncate } from "./prompt-budget.ts";
import {
  cutTranscript,
  type MarkedTranscript,
  redactedMarks,
} from "./transcript-cut.ts";

export interface EvidenceText {
  text: string;
  /** The pending section in `text`. */
  pending: PendingSectionResult;
  /** The reasons `text` gives for a cut action that the envelope lacks. */
  addedReasons: string[];
}

/** The redacted evidence, split after the transcript's label: only the
 *  transcript may be cut. Undefined when redaction reaches across the start of
 *  the transcript or changes its label. */
function redactedTranscriptStart(
  sectionsBefore: readonly string[],
  transcriptSection: string,
): { before: string; body: string } | undefined {
  const label = transcriptSection.slice(0, transcriptSection.indexOf("\n") + 1);
  // Redact everything before the cut: a key is hidden only as long as its
  // header is there, and that may stand in the part to cut or further up.
  const whole = redactSecrets(
    [...sectionsBefore, transcriptSection].join("\n\n"),
  );
  const before = redactSecrets([...sectionsBefore, label].join("\n\n"));
  if (!before.endsWith(label) || !whole.startsWith(before)) return undefined;
  return { before, body: whole.slice(before.length) };
}

function markedTranscript(
  envelope: ReviewEnvelope,
  body: string,
): MarkedTranscript {
  return {
    transcript: body,
    transcriptMarks: redactedMarks(
      envelope.transcriptMarks ?? [],
      envelope.transcript,
      body,
    ),
  };
}

/** Tries the whole command first, then the usual section, as `evidenceText`
 *  does. */
export function redactedTranscript(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): (MarkedTranscript & { shownLength: number }) | undefined {
  const askDecisions = renderAskDecisions(envelope.askDecisions);
  const first = pendingPermissionSection(envelope.request, config);
  const wide = first.wide
    ? wideEvidence(envelope, config, first, askDecisions)
    : undefined;
  const attempts: Array<{
    envelope: ReviewEnvelope;
    pending: PendingSectionResult;
  }> = [{ envelope, pending: first }];
  if (first.wide) {
    const usual = withUsualSection(envelope, config);
    attempts.push({ envelope: usual.envelope, pending: usual.pending });
  }
  for (const { envelope: current, pending } of attempts) {
    const sections = evidenceSections(
      current,
      config,
      pending.text,
      askDecisions,
    );
    const transcriptSection = sections.pop() ?? "";
    const start = redactedTranscriptStart(sections, transcriptSection);
    if (start !== undefined) {
      const marked = markedTranscript(current, start.body);
      return {
        ...marked,
        shownLength: wide?.transcriptLength ?? marked.transcript.length,
      };
    }
  }
  return undefined;
}

/** The evidence with the whole command: only the transcript is cut, down to its
 *  newest 4,000 characters. Undefined when that is still too long, or when
 *  redaction hides or changes the start of the transcript. */
function wideEvidence(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  pending: PendingSectionResult,
  askDecisions: string | undefined,
): { text: string; transcriptLength: number } | undefined {
  const sections = evidenceSections(
    envelope,
    config,
    pending.text,
    askDecisions,
  );
  const transcript = sections.pop() ?? "";
  const start = redactedTranscriptStart(sections, transcript);
  if (start === undefined) return;
  const room = evidenceBudget(envelope, config, pending.growth);
  const max = Math.max(room - start.before.length, transcriptFloor(config));
  const body =
    start.body.length <= max
      ? { transcript: start.body, transcriptMarks: [] }
      : cutTranscript(markedTranscript(envelope, start.body), max);
  if (body === undefined) return;
  const text = start.before + body.transcript;
  return text.length > evidenceBudget(envelope, config) + pending.growth
    ? undefined
    : { text, transcriptLength: body.transcript.length };
}

/** The usual section where the whole command does not fit with the rest of the
 *  evidence. The envelope was made for the whole command, so the reasons that
 *  the action is cut are added, unless an earlier reviewer's evidence did. */
function withUsualSection(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): Pick<EvidenceText, "pending" | "addedReasons"> & {
  envelope: ReviewEnvelope;
} {
  const pending = usualPendingSection(envelope.request, config);
  const completeness = envelope.evidenceCompleteness;
  if (completeness === undefined)
    return { envelope, pending, addedReasons: [] };
  const { reasons } = completeness;
  const addedReasons = pendingReasons(pending).filter(
    (reason) => !reasons.includes(reason),
  );
  return {
    envelope: {
      ...envelope,
      evidenceCompleteness: {
        ...completeness,
        reasons: [...reasons, ...addedReasons],
      },
    },
    pending,
    addedReasons,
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

export function evidenceText(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): EvidenceText {
  const askDecisions = renderAskDecisions(envelope.askDecisions);
  const first = pendingPermissionSection(envelope.request, config);
  if (!first.wide)
    return {
      text: usualEvidence(envelope, config, first, askDecisions),
      pending: first,
      addedReasons: [],
    };
  const wide = wideEvidence(envelope, config, first, askDecisions);
  if (wide !== undefined)
    return { text: wide.text, pending: first, addedReasons: [] };
  const usual = withUsualSection(envelope, config);
  return {
    text: usualEvidence(usual.envelope, config, usual.pending, askDecisions),
    pending: usual.pending,
    addedReasons: usual.addedReasons,
  };
}
