import { expect, test } from "bun:test";
import type { ReviewOutcome } from "../src/kernel/review-decision.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import { DEFAULT_RISK_POLICY } from "../src/modules/config/models/config-risk-policy.ts";
import { decision } from "./helpers.ts";

export type OutputFormat = ReviewerConfig["outputFormat"];
export type Outcome = ReviewOutcome;

const PARTIAL_REASON =
  "The model read only part of this review, so its approval does not count. Give it a larger context window (Ollama: num_ctx).";

const partial = (sessionID: unknown): string =>
  JSON.stringify({
    kind: "escalate",
    reason: PARTIAL_REASON,
    reviewSessionID: sessionID,
    decisionSource: "failure-safe",
    escalationDisposition: "manual",
  });

export function expectQuestion(result: {
  kind: string;
  reviewSessionID?: string;
}): void {
  expect(JSON.stringify(result)).toBe(partial(result.reviewSessionID));
}

export const failTokens = (sent: number): unknown => ({
  input: Math.max(1, Math.floor(sent / 7)),
});

const matchTokens = (sent: number): unknown => ({
  input: Math.ceil(sent / 4),
});

const zeroTokens = (): unknown => ({
  input: 0,
  cache: { read: 0, write: 0 },
});

const cachedTokens = (sent: number): unknown => {
  const total = Math.max(3, Math.ceil(sent / 5));
  const rest = total - 1;
  const read = Math.floor(rest / 2);
  return { input: 1, cache: { read, write: rest - read } };
};

interface WholePromptRun {
  review(): Promise<ReviewExecutionResult>;
  promptCount(): number;
}

/** Registers the cases both hosts share; each host supplies its own runner. */
export function wholePromptCases(
  run: (
    outputFormat: OutputFormat,
    outcome: Outcome,
    tokensFor: (sent: number) => unknown,
    overrides?: Partial<ReviewerConfig>,
  ) => WholePromptRun,
): void {
  test.each(["json_schema", "text"] as const)(
    "an allow for a partly read prompt asks with the exact reason (%s)",
    async (outputFormat) => {
      const testRun = run(outputFormat, "allow", failTokens);
      const result = await testRun.review();
      expect(result.kind).toBe("escalate");
      expect(JSON.stringify(result)).toBe(partial(result.reviewSessionID));
      expect(testRun.promptCount()).toBe(1);
    },
  );

  test.each(["json_schema", "text"] as const)(
    "onReviewerFailure deny denies a partly read approval (%s)",
    async (outputFormat) => {
      const testRun = run(outputFormat, "allow", failTokens, {
        riskPolicy: { ...DEFAULT_RISK_POLICY, onReviewerFailure: "deny" },
      });
      const result = await testRun.review();
      expect(JSON.stringify(result)).toBe(
        JSON.stringify({
          kind: "deny",
          reason: PARTIAL_REASON,
          reviewSessionID: result.reviewSessionID,
          decisionSource: "failure-safe",
          escalationDisposition: "deny",
        }),
      );
      expect(testRun.promptCount()).toBe(1);
    },
  );

  test.each(["json_schema", "text"] as const)(
    "a deny stays a deny with its own reason (%s)",
    async (outputFormat) => {
      const testRun = run(outputFormat, "deny", failTokens);
      const result = await testRun.review();
      expect(result.kind).toBe("deny");
      expect(result.reason).toBe(decision("deny").rationale);
      expect(result.reason).not.toBe(PARTIAL_REASON);
    },
  );

  test.each(["json_schema", "text"] as const)(
    "an escalate keeps its own reason (%s)",
    async (outputFormat) => {
      const testRun = run(outputFormat, "escalate", failTokens);
      const result = await testRun.review();
      expect(result.kind).toBe("escalate");
      expect(result.reason).toBe(decision("escalate").rationale);
      expect(result.decisionSource).toBe("llm-reviewer");
    },
  );

  test.each(["json_schema", "text"] as const)(
    "an allow with matching counts allows (%s)",
    async (outputFormat) => {
      const testRun = run(outputFormat, "allow", matchTokens);
      expect((await testRun.review()).kind).toBe("allow");
    },
  );

  test.each(["json_schema", "text"] as const)(
    "an allow with zero counts allows (%s)",
    async (outputFormat) => {
      const testRun = run(outputFormat, "allow", zeroTokens);
      expect((await testRun.review()).kind).toBe("allow");
    },
  );

  test.each(["json_schema", "text"] as const)(
    "cached tokens count toward the whole prompt (%s)",
    async (outputFormat) => {
      const testRun = run(outputFormat, "allow", cachedTokens);
      expect((await testRun.review()).kind).toBe("allow");
    },
  );
}

export function paddedTable(rows: number): string {
  const width = 40;
  const valueWidth = 80;
  const header = `| ${"Name".padEnd(width)} | ${"Value".padEnd(valueWidth)} |`;
  const rule = `| ${"-".repeat(width)} | ${"-".repeat(valueWidth)} |`;
  const body = Array.from(
    { length: rows },
    (_, index) =>
      `| ${`item-${index + 1}`.padEnd(width)} | ${`value-${index + 1}`.padEnd(valueWidth)} |`,
  );
  return [header, rule, ...body].join("\n");
}

// o200k_base tokens of the whole text-format prompt for a command that holds
// paddedTable(40).
export const PADDED_TABLE_40_TOKENS = 3894;
