import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../models/review-envelope.ts";
import { transcriptFloor } from "./evidence-layout.ts";
import { redactedTranscript } from "./evidence-text.ts";
import { buildEvidenceResult } from "./prompt/context.ts";
import {
  buildReviewerPrompt,
  REVIEWER_SYSTEM_PROMPT,
} from "./prompt/policy.ts";
import { tenantPolicy } from "./prompt/tenant-policy.ts";
import { cutTranscript, type MarkedTranscript } from "./transcript-cut.ts";

/** Three quarters of the window at 3.2 characters per token, which holds for
 *  the usual review text. JSON, minified code and older tokenizers need more
 *  tokens and use up part of the rest, which is left for the answer. */
const WINDOW_SHARE = 0.75;
export const CHARS_PER_TOKEN = 3.2;

/** Characters reserved for the prompt wrapper, output directive and separators. */
const PROMPT_OVERHEAD_CHARS = 3_000;

const MIN_EVIDENCE_ROOM_CHARS = 8_000;

const TRANSCRIPT_SHORTENED_REASON =
  "older messages were left out to fit the model's context window";

export type WindowFit =
  MarkedTranscript | { transcript?: undefined } | { refusal: string };

function tooSmallRefusal(contextTokens: number): string {
  return `This model's context window (${contextTokens.toLocaleString("en-US")} tokens) is too small for a review.`;
}

function tooLongRefusal(contextTokens: number): string {
  return `This request does not fit the model's context window (${contextTokens.toLocaleString("en-US")} tokens).`;
}

function promptOf(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  policy: string,
): string {
  const evidence = buildEvidenceResult(envelope, config);
  return buildReviewerPrompt(
    policy,
    evidence.text,
    config.outputFormat,
    evidence.pendingAction,
  );
}

function promptLength(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  policy: string,
): number {
  return (
    REVIEWER_SYSTEM_PROMPT.length + promptOf(envelope, config, policy).length
  );
}

/** A copy with the candidate transcript and the reason the model is told
 *  about, so the measurement includes that longer prompt. */
function withTranscript(
  envelope: ReviewEnvelope,
  fitted: MarkedTranscript,
): ReviewEnvelope {
  const next: ReviewEnvelope = { ...envelope, ...fitted };
  const reasons = envelope.evidenceCompleteness?.reasons;
  if (
    envelope.evidenceCompleteness === undefined ||
    reasons === undefined ||
    reasons.includes(TRANSCRIPT_SHORTENED_REASON)
  )
    return next;
  return {
    ...next,
    evidenceCompleteness: {
      ...envelope.evidenceCompleteness,
      reasons: [...reasons, TRANSCRIPT_SHORTENED_REASON],
    },
  };
}

export function markTranscriptShortened(envelope: ReviewEnvelope): void {
  const reasons = envelope.evidenceCompleteness?.reasons;
  if (reasons !== undefined && !reasons.includes(TRANSCRIPT_SHORTENED_REASON))
    reasons.push(TRANSCRIPT_SHORTENED_REASON);
}

function shortenToFit(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  policy: string,
  limit: number,
  initialLength: number,
): MarkedTranscript | undefined {
  const redacted = redactedTranscript(envelope, config);
  if (redacted === undefined) return;
  const floor = Math.min(transcriptFloor(config), redacted.transcript.length);
  const measure = (fitted: MarkedTranscript): number =>
    promptLength(withTranscript(envelope, fitted), config, policy);
  let excess = initialLength - limit;
  let currentLength = redacted.shownLength;
  for (let attempt = 0; attempt < 3; attempt++) {
    const target = Math.max(floor, currentLength - excess);
    if (target <= floor) break;
    const candidate = cutTranscript(redacted, target);
    if (candidate === undefined) return;
    const length = measure(candidate);
    if (length <= limit) return candidate;
    excess = length - limit;
    currentLength = candidate.transcript.length;
  }
  const shortest = cutTranscript(redacted, floor);
  if (shortest === undefined) return;
  return measure(shortest) <= limit ? shortest : undefined;
}

/** Only the oldest transcript text gives way. `{}` means the prompt stays as it
 *  is, because it fits or the window is unknown. `addedChars` is what the host
 *  adds to every request. */
export function fitToWindow(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
  contextTokens: number | undefined,
  addedChars = 0,
): WindowFit {
  if (
    contextTokens === undefined ||
    !Number.isFinite(contextTokens) ||
    contextTokens <= 0
  )
    return {};
  const policy = tenantPolicy(config, envelope);
  const limit =
    Math.floor(contextTokens * WINDOW_SHARE * CHARS_PER_TOKEN) - addedChars;
  const fixed =
    REVIEWER_SYSTEM_PROMPT.length + policy.length + PROMPT_OVERHEAD_CHARS;
  const initialLength = promptLength(envelope, config, policy);
  if (initialLength <= limit) return {};
  const refusal =
    limit - fixed < MIN_EVIDENCE_ROOM_CHARS
      ? tooSmallRefusal(contextTokens)
      : tooLongRefusal(contextTokens);
  return (
    shortenToFit(envelope, config, policy, limit, initialLength) ?? { refusal }
  );
}
