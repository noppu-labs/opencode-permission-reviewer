import type { EvidenceCompleteness } from "../../kernel/actor-context-types.ts";
import type { ReviewExecutionResult } from "../../kernel/review-result.ts";
import type { ReviewerConfig } from "../../kernel/reviewer-config.ts";
import { isRecord } from "../../utils/is-record.ts";
import { applyEscalationDisposition } from "./escalation.ts";

// Ordinary whole prompts stay below this: at most 5.1 characters per token,
// measured with six tokenizers on full prompts with commands, code, tables,
// JSON, German and Chinese.
const MAX_CHARS_PER_TOKEN = 6;

const PARTIAL_PROMPT_REASON =
  "The model read only part of this review, so its approval does not count. Give it a larger context window (Ollama: num_ctx).";

export const SYSTEM_ONE_PARTIAL_REASON =
  "The model read only part of this review, so its approval does not count. Its context window may be too small, or its server reports too few input tokens.";

export const NOT_COMPARED_WARNING =
  "the reported token count leaves out cached tokens in this model's format, so it was not compared with the prompt";

// Packages whose language API is Anthropic Messages. Its input count leaves out
// cached tokens, so a count without any cached tokens cannot be compared with
// the prompt.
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

// Most tokenizers pack long runs of these characters into few tokens, as in a
// padded table or a separator line. Of others, each can cost a token or more.
const PACKED_CHARS: ReadonlySet<string> = new Set([
  " ",
  "\t",
  "\n",
  "-",
  "=",
  "_",
  "*",
  "#",
  ".",
  "~",
  "\u2500",
]);

/** The characters of a text, a run of one `PACKED_CHARS` character as three at
 *  most. */
export function countChars(text: string): number {
  let total = 0;
  let run = 0;
  let previous = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === previous && PACKED_CHARS.has(char)) {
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

/** `countedChars` leaves out text the host adds, so a cut prompt can pass. A
 *  server that reports no tokens counts as whole. */
export function promptTokenVerdict(
  countedChars: number,
  tokens: unknown,
): PromptTokenVerdict {
  const read = tokenCount(tokens);
  if (read === 0 || countedChars / read <= MAX_CHARS_PER_TOKEN) return "whole";
  if (cachedTokenCount(tokens) > 0) return "partial";
  return "needs-package";
}

/** False when the answer says it was shortened or reports too few input tokens. */
export function systemOneReadWhole(
  sentChars: number,
  response: unknown,
): boolean {
  if (!isRecord(response)) return true;
  if (response.truncated === true) return false;
  const usage = response.usage;
  if (!isRecord(usage)) return true;
  // A server that reports these two leaves the cached part out of input_tokens.
  const read =
    positiveNumber(usage.input_tokens) +
    positiveNumber(usage.cache_read_input_tokens) +
    positiveNumber(usage.cache_creation_input_tokens);
  if (read === 0) return true;
  return sentChars / read <= MAX_CHARS_PER_TOKEN;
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

/** Turn a final allow into a question or a denial when the server read only
 *  part of the prompt. A failed package lookup counts as partly read. */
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
