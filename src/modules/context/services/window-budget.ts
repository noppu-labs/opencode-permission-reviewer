import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../models/review-envelope.ts";
import { transcriptFloor } from "./evidence-layout.ts";
import { redactedTranscriptBody } from "./evidence-text.ts";
import { buildEvidenceResult } from "./prompt/context.ts";
import {
  buildReviewerPrompt,
  DEFAULT_TENANT_POLICY,
  REVIEWER_SYSTEM_PROMPT,
} from "./prompt/policy.ts";
import { truncateKeepEnd } from "./prompt-budget.ts";

/** Three quarters of the window at 3.2 characters per token, the densest text
 *  we measured; the rest is left for the answer. */
const WINDOW_SHARE = 0.75;
export const CHARS_PER_TOKEN = 3.2;

/** Characters reserved for the prompt wrapper, output directive and separators. */
const PROMPT_OVERHEAD_CHARS = 3_000;

/** The least room left for evidence before the window is too small. */
const MIN_EVIDENCE_ROOM_CHARS = 8_000;

/** Room kept for the cut mark `truncateKeepEnd` adds before the kept text. */
const CUT_MARK_RESERVE_CHARS: number = '<truncated characters="999999999" />\n'
  .length;

/** The reason added to EVIDENCE_COMPLETENESS when the transcript is shortened. */
const TRANSCRIPT_SHORTENED_REASON =
  "older messages were left out to fit the model's context window";

export type WindowFit = { transcript?: string } | { refusal: string };

function groupThousands(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function tooSmallRefusal(contextTokens: number): string {
  return `This model's context window (${groupThousands(contextTokens)} tokens) is too small for a review.`;
}

function tooLongRefusal(contextTokens: number): string {
  return `This request does not fit the model's context window (${groupThousands(contextTokens)} tokens).`;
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
  transcript: string,
): ReviewEnvelope {
  const next = { ...envelope, transcript };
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

/** Add the shortened-transcript reason to an envelope's completeness in place. */
export function markTranscriptShortened(envelope: ReviewEnvelope): void {
  const reasons = envelope.evidenceCompleteness?.reasons;
  if (reasons !== undefined && !reasons.includes(TRANSCRIPT_SHORTENED_REASON))
    reasons.push(TRANSCRIPT_SHORTENED_REASON);
}

/** Fit the review prompt to the model's context window. Only the oldest
 *  transcript text gives way. `addedChars` is what the host adds to every
 *  request, subtracted from the limit. A large or unknown window returns an
 *  unchanged result; an impossible fit is a refusal. */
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
  const policy = config.policy ?? DEFAULT_TENANT_POLICY;
  const limit =
    Math.floor(contextTokens * WINDOW_SHARE * CHARS_PER_TOKEN) - addedChars;
  const fixed =
    REVIEWER_SYSTEM_PROMPT.length + policy.length + PROMPT_OVERHEAD_CHARS;
  if (limit - fixed < MIN_EVIDENCE_ROOM_CHARS)
    return { refusal: tooSmallRefusal(contextTokens) };
  const initialLength = promptLength(envelope, config, policy);
  if (initialLength <= limit) return {};
  const refusal = tooLongRefusal(contextTokens);
  const redacted = redactedTranscriptBody(envelope, config);
  if (redacted === undefined) return { refusal };
  const floor = Math.min(transcriptFloor(config), redacted.length);
  const shortest = truncateKeepEnd(redacted, floor);
  const measure = (transcript: string): number =>
    promptLength(withTranscript(envelope, transcript), config, policy);
  let excess = initialLength - limit;
  let currentLength = redacted.length;
  for (let attempt = 0; attempt < 3; attempt++) {
    const target = Math.max(
      floor,
      currentLength - excess - CUT_MARK_RESERVE_CHARS,
    );
    if (target <= floor) break;
    const candidate = truncateKeepEnd(redacted, target);
    const length = measure(candidate);
    if (length <= limit) return { transcript: candidate };
    excess = length - limit;
    currentLength = candidate.length;
  }
  if (measure(shortest) <= limit) return { transcript: shortest };
  return { refusal };
}
