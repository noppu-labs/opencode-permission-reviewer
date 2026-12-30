import type { EvidenceCompleteness } from "../../kernel/actor-context-types.ts";
import type { ReviewExecutionResult } from "../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../kernel/reviewer-config.ts";
import { isRecord } from "../../utils/is-record.ts";
import { applyEscalationDisposition } from "./escalation.ts";

// Benchmark runs have at most 4.7 characters per reported token, and a deeply
// indented text measured with six tokenizers has 5.4. Above 6, a part was not
// read.
// Anthropic's message format reports only uncached input, so a count without
// cached tokens from it is not comparable with the prompt.
const MAX_CHARS_PER_TOKEN = 6;

/** Why an approval whose prompt was only partly read does not count. */
const PARTIAL_PROMPT_REASON =
  "The model read only part of this review, so its approval does not count. Give it a larger context window (Ollama: num_ctx).";

export const NOT_COMPARED_WARNING =
  "the reported token count leaves out cached tokens in this model's format, so it was not compared with the prompt";

// Packages whose language API is Anthropic Messages, compared as whole strings.
const ANTHROPIC_FORMAT_PACKAGES: ReadonlySet<string> = new Set([
  "@opencode/ai/providers/anthropic",
  "@opencode/ai/providers/anthropic-compatible",
  "@opencode/ai/providers/google-vertex/messages",
  "@opencode/ai/providers/google-vertex-messages",
  "@opencode/ai/providers/minimax/messages",
  "@opencode/ai/providers/amazon-bedrock/mantle/messages",
  "@opencode/ai/providers/alibaba/messages",
  "@opencode/ai/providers/meta/messages",
  "@opencode/ai/providers/moonshot/messages",
  "@opencode/ai/providers/zai-coding-plan/messages",
  "@opencode/ai/providers/azure/messages",
  "@opencode/ai/providers/vercel-ai-gateway/messages",
  "@ai-sdk/anthropic",
  "@ai-sdk/google-vertex/anthropic",
  "aisdk:@ai-sdk/anthropic",
  "aisdk:@ai-sdk/google-vertex/anthropic",
]);

/** Whether the package's whole name speaks Anthropic's message format. */
export function speaksAnthropicFormat(
  packageName: string | undefined,
): boolean {
  return (
    packageName !== undefined && ANTHROPIC_FORMAT_PACKAGES.has(packageName)
  );
}

function positiveNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

function cachedTokenCount(tokens: unknown): number {
  if (!isRecord(tokens)) return 0;
  const cache = isRecord(tokens.cache) ? tokens.cache : {};
  return positiveNumber(cache.read) + positiveNumber(cache.write);
}

function tokenCount(tokens: unknown): number {
  if (!isRecord(tokens)) return 0;
  // Both hosts store input without its cached part, so the sum is the prompt.
  return positiveNumber(tokens.input) + cachedTokenCount(tokens);
}

export type PromptTokenVerdict = "whole" | "partial" | "needs-package";

/** Count each run of one character as at most three characters, in one pass. */
export function countChars(text: string): number {
  let total = 0;
  let run = 0;
  let previous = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === previous) {
      run += 1;
      if (run <= 3) total += 1;
    } else {
      previous = char;
      run = 1;
      total += 1;
    }
  }
  return total;
}

/**
 * Whether the reported tokens cover the whole prompt. `countedChars` is the
 * text the plugin sent, with runs of one character capped at three; text the
 * host adds itself is not counted, which only makes the check more cautious
 * about asking. A server that reports nothing is whole. Without cached tokens,
 * a count too small to match the prompt needs its package checked.
 */
export function promptTokenVerdict(
  countedChars: number,
  tokens: unknown,
): PromptTokenVerdict {
  const read = tokenCount(tokens);
  if (read === 0 || countedChars / read <= MAX_CHARS_PER_TOKEN) return "whole";
  if (cachedTokenCount(tokens) > 0) return "partial";
  return "needs-package";
}

export function addNotComparedWarning(envelope: {
  evidenceCompleteness?: Pick<EvidenceCompleteness, "reasons">;
}): void {
  const reasons = envelope.evidenceCompleteness?.reasons;
  if (reasons !== undefined && !reasons.includes(NOT_COMPARED_WARNING))
    reasons.push(NOT_COMPARED_WARNING);
}

function partialResult(
  config: ReviewerConfig,
  reviewSessionID: string,
): ReviewExecutionResult {
  return applyEscalationDisposition(
    {
      kind: "escalate",
      reason: PARTIAL_PROMPT_REASON,
      reviewSessionID,
      decisionSource: "failure-safe",
    },
    config,
    "reviewer-failure",
  );
}

/**
 * Turn a final allow into a question when the server read only part of the
 * prompt. A deny or another escalate stays as it is. The package lookup runs
 * only for a too-small count that reports no cached tokens.
 */
export async function requireWholePrompt(
  result: ReviewExecutionResult,
  countedChars: number,
  tokens: unknown,
  config: ReviewerConfig,
  reviewSessionID: string,
  lookupPackage: () => Promise<string | undefined>,
  onNotCompared: () => void,
): Promise<ReviewExecutionResult> {
  if (result.kind !== "allow") return result;
  const verdict = promptTokenVerdict(countedChars, tokens);
  if (verdict === "whole") return result;
  if (verdict === "partial") return partialResult(config, reviewSessionID);
  let packageName: string | undefined;
  try {
    packageName = await lookupPackage();
  } catch {
    packageName = undefined;
  }
  if (!speaksAnthropicFormat(packageName))
    return partialResult(config, reviewSessionID);
  onNotCompared();
  return result;
}
