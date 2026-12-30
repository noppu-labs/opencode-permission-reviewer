import { expect, test } from "bun:test";
import {
  promptTokenVerdict,
  speaksAnthropicFormat,
} from "../src/modules/decision/whole-prompt.ts";

const withCounts = (input: number, read: number, write: number): unknown => ({
  input,
  cache: { read, write },
});

test("6,000 characters with 600 + 400 tokens pass and 6,001 do not", () => {
  const tokens = withCounts(600, 400, 0);
  expect(promptTokenVerdict(6000, tokens)).toBe("whole");
  expect(promptTokenVerdict(6001, tokens)).toBe("partial");
});

test("cache write tokens count toward the whole prompt", () => {
  const tokens = withCounts(600, 0, 400);
  expect(promptTokenVerdict(6000, tokens)).toBe("whole");
  expect(promptTokenVerdict(6001, tokens)).toBe("partial");
});

test.each([
  ["undefined tokens", undefined],
  ["empty tokens", {}],
  ["zero counts", withCounts(0, 0, 0)],
  ["NaN count", { input: Number.NaN }],
  ["text count", { input: "1000" }],
  ["text tokens", "1000"],
  ["negative counts", withCounts(-5, -10, -1)],
])("%s pass", (_name, tokens) => {
  expect(promptTokenVerdict(6000, tokens)).toBe("whole");
});

test("28,000 characters and 4,098 tokens fail", () => {
  expect(promptTokenVerdict(28000, { input: 4098 })).toBe("needs-package");
});

test.each([1.3, 5.4])("%s characters per token pass", (ratio) => {
  expect(promptTokenVerdict(ratio * 1000, { input: 1000 })).toBe("whole");
});

const ANTHROPIC_PACKAGES = [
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
];

const OTHER_PACKAGES = [
  undefined,
  "",
  "anthropic",
  "claude",
  "@opencode/ai/providers/openai-compatible",
  "@opencode/ai/providers/openai",
  "@opencode/ai/providers/minimax",
  "@opencode/ai/providers/google-vertex",
  "@opencode/ai/providers/cloudflare-ai-gateway",
  "@ai-sdk/openai",
  "@ai-sdk/google-vertex",
  "aisdk:@ai-sdk/openai",
];

test("a too-small count without cached tokens needs the package", () => {
  expect(promptTokenVerdict(28000, { input: 4098 })).toBe("needs-package");
  expect(
    promptTokenVerdict(28000, { input: 1, cache: { read: 1, write: 0 } }),
  ).toBe("partial");
  expect(promptTokenVerdict(28000, { input: 7000 })).toBe("whole");
});

test("the package list names only packages that speak Anthropic's format", () => {
  for (const packageName of ANTHROPIC_PACKAGES)
    expect(
      speaksAnthropicFormat(packageName),
      `${packageName} should speak Anthropic format`,
    ).toBe(true);
  for (const packageName of OTHER_PACKAGES)
    expect(
      speaksAnthropicFormat(packageName),
      `${String(packageName)} should not speak Anthropic format`,
    ).toBe(false);
});
