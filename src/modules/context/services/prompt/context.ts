import type {
  PermissionRequest,
  PermissionToolSource,
} from "../../../../kernel/permission-request.ts";
import type { ReviewerConfig } from "../../../../kernel/reviewer-config.ts";
import { redactSecrets } from "../../../../utils/redact.ts";
import type { MessageWithParts } from "../../models/message.ts";
import type {
  ReviewEnvelope,
  TranscriptMark,
} from "../../models/review-envelope.ts";
import { transcriptChars } from "../evidence-layout.ts";
import { type EvidenceText, evidenceText } from "../evidence-text.ts";
import { distinctIntentSummaries, literalUserText } from "../intent-history.ts";
import {
  messageSummary,
  transcriptFingerprint,
  transcriptParts,
} from "../message-summary.ts";
import { pendingPermissionSection } from "../pending-permission.ts";
import { keepMostRecentBlocks, truncateKeepEnd } from "../prompt-budget.ts";
import { MESSAGE_SEPARATOR } from "../transcript-cut.ts";

export function buildMarkedTranscript(
  messages: MessageWithParts[],
  config: ReviewerConfig,
  options?: {
    omitUserMessages?: boolean;
    pendingTool?: PermissionToolSource;
    request?: PermissionRequest;
  },
): { transcript: string; transcriptMarks: TranscriptMark[] } {
  const selected = messages.slice(-config.transcriptMessages);
  // Budget from the newest message backwards so the recency-sensitive tail of
  // the conversation always survives a cut; the oldest messages of the window
  // are dropped first.
  const kept: Array<{ text: string; label: string }> = [];
  const seen = new Set<string>();
  const growth =
    options?.request === undefined
      ? 0
      : pendingPermissionSection(options.request, config).growth;
  let remaining = transcriptChars(config, growth);
  for (const message of [...selected].reverse()) {
    const parts = transcriptParts(message, options);
    const summary = messageSummary({ ...message, parts }, config.maxPartChars);
    if (!summary) continue;
    const fingerprint = transcriptFingerprint(summary);
    if (message.info.role !== "user" && seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    const separator = kept.length === 0 ? 0 : MESSAGE_SEPARATOR.length;
    if (remaining <= separator) break;
    const label = summary.slice(0, summary.indexOf("\n"));
    const bounded = truncateKeepEnd(summary, remaining - separator);
    kept.push({ text: bounded, label });
    remaining -= bounded.length + separator;
  }
  const transcriptMarks: TranscriptMark[] = [];
  const texts: string[] = [];
  let at = 0;
  for (const { text, label } of kept.reverse()) {
    transcriptMarks.push({ at, label });
    texts.push(text);
    at += text.length + MESSAGE_SEPARATOR.length;
  }
  return {
    transcript: texts.join(MESSAGE_SEPARATOR),
    transcriptMarks,
  };
}

export function buildTranscript(
  ...args: Parameters<typeof buildMarkedTranscript>
): string {
  return buildMarkedTranscript(...args).transcript;
}

/** Keep the newest occurrence of literal user text, preserving chronological order. */
export function selectIntentMessages(
  messages: MessageWithParts[],
  limit: number,
): MessageWithParts[] {
  const seen = new Set<string>();
  const selected: MessageWithParts[] = [];
  for (const message of [...messages].reverse()) {
    if (message.info.role !== "user" || message.info.synthetic === true)
      continue;
    const text = literalUserText(message);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    selected.push(message);
    if (selected.length >= limit) break;
  }
  return selected.reverse();
}

/** Render the USER_INTENT_HISTORY section. In a delegated session there is no
 *  human-authored user text at all (every user-role message is the parent
 *  agent's briefing or a `task_id` follow-up), so the section is emptied
 *  rather than risking agent instructions being read as human intent — they
 *  already appear, correctly labeled, in LOCAL_SESSION_CONTEXT. */
export function buildIntentHistory(
  messages: MessageWithParts[],
  config: ReviewerConfig,
  options?: { delegatedSession?: boolean },
): string {
  if (options?.delegatedSession === true) return "";
  const summaries = distinctIntentSummaries(
    selectIntentMessages(messages, config.intentMessages),
    config,
  );
  return keepMostRecentBlocks(
    summaries.slice(-config.intentMessages),
    config.maxIntentChars,
  );
}

export function buildEvidence(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): string {
  return buildEvidenceResult(envelope, config).text;
}

interface EvidenceResult extends Pick<EvidenceText, "text" | "addedReasons"> {
  actionEvidenceComplete: boolean;
  pendingAction: string;
}

/** The returned `pendingAction` is the first section's text after the same
 *  last redaction pass as `text`; where the budget cut that section or
 *  redaction hid part of the action, `actionEvidenceComplete` is false. */
export function buildEvidenceResult(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): EvidenceResult {
  const { text, pending, addedReasons } = evidenceText(envelope, config);
  return {
    text,
    addedReasons,
    pendingAction: redactSecrets(pending.text),
    actionEvidenceComplete:
      envelope.actionEvidenceComplete !== false &&
      pending.actionEvidenceComplete &&
      text.startsWith(`PENDING_PERMISSION\n${pending.text}\n\n`) &&
      (envelope.verifiedScript === undefined ||
        text.includes(envelope.verifiedScript.text)),
  };
}

/** Sets `actionEvidenceComplete` on the envelope, adds the reasons for a cut
 *  action, and returns the evidence for a reviewer. */
export function reviewerEvidence(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): EvidenceResult {
  const evidence = buildEvidenceResult(envelope, config);
  envelope.actionEvidenceComplete = evidence.actionEvidenceComplete;
  // The same list, because the V1 audit already holds it.
  envelope.evidenceCompleteness?.reasons.push(...evidence.addedReasons);
  return evidence;
}

export function normalizeMessages(value: unknown): MessageWithParts[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const record = item as Record<string, unknown>;
    const info =
      typeof record.info === "object" && record.info !== null
        ? record.info
        : {};
    const parts = Array.isArray(record.parts)
      ? record.parts.filter(
          (part): part is Record<string, unknown> =>
            typeof part === "object" && part !== null,
        )
      : [];
    return [{ info: info as MessageWithParts["info"], parts }];
  });
}
