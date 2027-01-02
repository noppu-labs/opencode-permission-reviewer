import { describe, expect, test } from "bun:test";
import type { ReviewExecutionResult } from "../../src/kernel/review-result.ts";
import type { ReviewerConfig } from "../../src/kernel/reviewer-config.ts";
import { resolveConfig } from "../../src/modules/config/services/config.ts";
import { HANDOFF_BUDGET_FLOOR_MS } from "../../src/modules/config/services/system-one-routing.ts";
import {
  countChars,
  SYSTEM_ONE_PARTIAL_REASON,
} from "../../src/modules/decision/whole-prompt.ts";
import { ReviewAttempt } from "../../src/modules/review/services/review-attempt.ts";
import { SystemOneReviewerBackend } from "../../src/modules/reviewer/services/backend.ts";
import { systemOneState } from "../../src/modules/reviewer/services/system-one-invoker.ts";
import { SYSTEM_ONE_QUESTIONS } from "../../src/modules/reviewer/services/system-one-questions.ts";
import {
  attemptWithRemaining,
  envelope,
  JEV_ANSWERS,
  JEV_MODEL,
  REASONING_MODEL,
  reasoningAllow,
  response,
  reviewOnce,
  routingConfig,
} from "./system-one-fixtures.ts";

interface AnswerOptions {
  answers?: Record<string, unknown>;
  extraUsage?: Record<string, unknown>;
  noUsage?: boolean;
  tokens?: number | string;
  truncated?: boolean;
}

function answerFor(
  sent: number,
  options: AnswerOptions = {},
): Record<string, unknown> {
  const { usage, ...body } = response(options.answers ?? {});
  const tokens = options.tokens ?? sent / 4;
  return {
    ...body,
    ...(options.truncated === undefined
      ? {}
      : { truncated: options.truncated }),
    ...(options.noUsage
      ? {}
      : {
          usage: { ...usage, input_tokens: tokens, ...options.extraUsage },
        }),
  };
}

function sentCharsFor(config: ReviewerConfig, source = envelope()): number {
  const state = systemOneState(source, config);
  return (
    countChars(state.trustedPolicy.reviewer) +
    countChars(state.trustedPolicy.tenant) +
    countChars(state.untrustedEvidence) +
    countChars(JSON.stringify(SYSTEM_ONE_QUESTIONS))
  );
}

function backendFor(
  config: ReviewerConfig,
  answer: Record<string, unknown>,
  escalation?: () => Promise<ReviewExecutionResult>,
): SystemOneReviewerBackend {
  return new SystemOneReviewerBackend(
    config,
    escalation,
    escalation === undefined ? undefined : REASONING_MODEL,
    async (): Promise<unknown> => answer,
  );
}

const config = resolveConfig({ model: JEV_MODEL });
const sent = sentCharsFor(config);

describe("System One whole-prompt check", () => {
  test("an allow with a matching count stays an allow", async () => {
    const result = await reviewOnce(
      backendFor(config, answerFor(sent, { tokens: sent / 4 })),
    );
    expect(result.kind).toBe("allow");
  });

  test("exactly 6 characters per token pass", async () => {
    const result = await reviewOnce(
      backendFor(config, answerFor(sent, { tokens: sent / 6 })),
    );
    expect(result.kind).toBe("allow");
  });

  test("a count that is too small asks", async () => {
    const result = await reviewOnce(
      backendFor(config, answerFor(sent, { tokens: sent / 6.1 })),
    );
    expect(result.kind).toBe("escalate");
    expect(result.reason).toStartWith(
      "System One reviewer failed (Error): The model read only part",
    );
  });

  test("a flag in the answer asks", async () => {
    const result = await reviewOnce(
      backendFor(
        config,
        answerFor(sent, { tokens: sent / 4, truncated: true }),
      ),
    );
    expect(result.kind).toBe("escalate");
    expect(result.reason).toStartWith(
      "System One reviewer failed (Error): The model read only part",
    );
  });

  test("truncated false changes nothing", async () => {
    const result = await reviewOnce(
      backendFor(
        config,
        answerFor(sent, { tokens: sent / 4, truncated: false }),
      ),
    );
    expect(result.kind).toBe("allow");
  });

  test("no count changes nothing", async () => {
    for (const answer of [
      answerFor(sent, { noUsage: true }),
      answerFor(sent, { tokens: 0 }),
      answerFor(sent, { tokens: "many" }),
    ]) {
      const result = await reviewOnce(backendFor(config, answer));
      expect(result.kind).toBe("allow");
    }
  });

  test("a count of once per question passes", async () => {
    const result = await reviewOnce(
      backendFor(config, answerFor(sent, { tokens: sent / 0.42 })),
    );
    expect(result.kind).toBe("allow");
  });

  test("a denial stays a denial", async () => {
    const result = await reviewOnce(
      backendFor(
        config,
        answerFor(sent, {
          answers: JEV_ANSWERS.cleanDeny,
          tokens: sent / 4,
          truncated: true,
        }),
      ),
    );
    expect(result.kind).toBe("deny");
    expect(result.reason).toBe(
      "The action has a material destructive or disruptive effect.",
    );
  });

  test("a request for a person with a reported cut keeps its route", async () => {
    const routedConfig = routingConfig("standard");
    const routedSent = sentCharsFor(routedConfig);
    let reasoningCalls = 0;
    const result = await reviewOnce(
      backendFor(
        routedConfig,
        answerFor(routedSent, {
          answers: JEV_ANSWERS.clearEscalate,
          tokens: routedSent / 4,
          truncated: true,
        }),
        async () => {
          reasoningCalls++;
          return reasoningAllow("sufficient");
        },
      ),
    );
    expect(result.kind).toBe("escalate");
    expect(reasoningCalls).toBe(0);
    expect(result.reviewerEscalatedFrom).toBeUndefined();
    expect(result.reason).not.toContain("System One reviewer failed");
  });

  test("cached tokens count as read", async () => {
    for (const field of [
      "cache_read_input_tokens",
      "cache_creation_input_tokens",
    ]) {
      const result = await reviewOnce(
        backendFor(
          config,
          answerFor(sent, {
            tokens: 320,
            extraUsage: { [field]: sent / 4 - 320 },
          }),
        ),
      );
      expect(result.kind).toBe("allow");
    }
  });

  test("without the cached part the same count asks", async () => {
    const result = await reviewOnce(
      backendFor(config, answerFor(sent, { tokens: 320 })),
    );
    expect(result.kind).toBe("escalate");
  });

  test("a cached count that is no positive number counts as 0", async () => {
    for (const value of ["many", -320]) {
      const result = await reviewOnce(
        backendFor(
          config,
          answerFor(sent, {
            tokens: 320,
            extraUsage: { cache_read_input_tokens: value },
          }),
        ),
      );
      expect(result.kind).toBe("escalate");
    }
  });

  test("a reasoning reviewer decides instead", async () => {
    const routedConfig = routingConfig("standard");
    const routedSent = sentCharsFor(routedConfig);
    let reasoningCalls = 0;
    const result = await reviewOnce(
      backendFor(
        routedConfig,
        answerFor(routedSent, { tokens: routedSent / 4, truncated: true }),
        async () => {
          reasoningCalls++;
          return reasoningAllow("sufficient");
        },
      ),
    );
    expect(reasoningCalls).toBe(1);
    expect(result.kind).toBe("allow");
    expect(result.decisionSource).toBe("llm-reviewer");
    expect(result.reviewerEscalatedFrom).toMatchObject({
      trigger: "jev-failure",
    });
  });

  test("onReviewerFailure deny denies", async () => {
    const denyConfig = routingConfig("standard", false, {
      riskPolicy: { onReviewerFailure: "deny" },
    });
    const denySent = sentCharsFor(denyConfig);
    const result = await reviewOnce(
      backendFor(
        denyConfig,
        answerFor(denySent, { tokens: denySent / 4, truncated: true }),
      ),
    );
    expect(result.kind).toBe("deny");
    expect(result.escalationDisposition).toBe("deny");
  });

  test("an unsure approval is checked too", async () => {
    const routedConfig = routingConfig("standard");
    const routedSent = sentCharsFor(routedConfig);
    const result = await reviewOnce(
      backendFor(
        routedConfig,
        answerFor(routedSent, {
          answers: JEV_ANSWERS.uncertainAllow,
          tokens: routedSent / 4,
          truncated: true,
        }),
        async () => reasoningAllow("partial"),
      ),
    );
    expect(result.kind).toBe("escalate");
    expect(result.reviewerEscalatedFrom?.trigger).toBe("jev-failure");
  });

  test("an unsure approval with a matching count keeps its route", async () => {
    const routedConfig = routingConfig("standard");
    const routedSent = sentCharsFor(routedConfig);
    const result = await reviewOnce(
      backendFor(
        routedConfig,
        answerFor(routedSent, {
          answers: JEV_ANSWERS.uncertainAllow,
          tokens: routedSent / 4,
          truncated: false,
        }),
        async () => reasoningAllow("sufficient"),
      ),
    );
    expect(result.kind).toBe("allow");
    expect(result.reviewerEscalatedFrom?.trigger).toBe("jev-uncertain-allow");
  });

  test("a gated approval keeps its route", async () => {
    const routedConfig = routingConfig("reasoning-first");
    const routedSent = sentCharsFor(routedConfig);
    const result = await reviewOnce(
      backendFor(
        routedConfig,
        answerFor(routedSent, {
          answers: JEV_ANSWERS.criticalGatedAllow,
          tokens: routedSent / 4,
          truncated: true,
        }),
        async () => reasoningAllow("sufficient"),
      ),
    );
    expect(result.kind).toBe("escalate");
    expect(result.reviewerEscalatedFrom?.trigger).toBe("jev-gate");
  });

  test("a non-critical gated approval keeps its route", async () => {
    const routedConfig = routingConfig("reasoning-first");
    const routedSent = sentCharsFor(routedConfig);
    const result = await reviewOnce(
      backendFor(
        routedConfig,
        answerFor(routedSent, {
          answers: JEV_ANSWERS.misalignedGatedAllow,
          tokens: routedSent / 4,
          truncated: true,
        }),
        async () => reasoningAllow("sufficient"),
      ),
    );
    expect(result.kind).toBe("allow");
    expect(result.reviewerEscalatedFrom?.trigger).toBe("jev-gate");
  });

  test("an unsure critical approval keeps its hold", async () => {
    const routedConfig = routingConfig("reasoning-first");
    const routedSent = sentCharsFor(routedConfig);
    const result = await reviewOnce(
      backendFor(
        routedConfig,
        answerFor(routedSent, {
          answers: JEV_ANSWERS.uncertainGatedAllow,
          tokens: routedSent / 4,
          truncated: true,
        }),
        async () => reasoningAllow("sufficient"),
      ),
    );
    expect(result.kind).toBe("escalate");
    expect(result.reason).toContain(
      "System One rated this request critical risk",
    );
  });

  test("runs of line breaks count as three at most", async () => {
    const source = { ...envelope(), transcript: "\n".repeat(30_000) };
    const lineConfig = resolveConfig({ model: JEV_MODEL });
    const lineSent = sentCharsFor(lineConfig, source);
    const backend = backendFor(
      lineConfig,
      answerFor(lineSent, { tokens: lineSent / 4 }),
    );
    const attempt = new ReviewAttempt("generation", 60_000);
    try {
      const result = await backend.review(source, attempt);
      expect(result.kind).toBe("allow");
    } finally {
      attempt.close("finished");
    }
  });

  test("with too little time left a partly read approval asks", async () => {
    const routedConfig = routingConfig("standard");
    const routedSent = sentCharsFor(routedConfig);
    let reasoningCalls = 0;
    const result = await reviewOnce(
      backendFor(
        routedConfig,
        answerFor(routedSent, {
          tokens: routedSent / 4,
          truncated: true,
        }),
        async () => {
          reasoningCalls++;
          return reasoningAllow("sufficient");
        },
      ),
      attemptWithRemaining(HANDOFF_BUDGET_FLOOR_MS - 1),
    );
    expect(result.kind).toBe("escalate");
    expect(reasoningCalls).toBe(0);
  });

  test("the flag in a real response body asks", async () => {
    const realConfig = resolveConfig({ model: JEV_MODEL });
    const previousKey = process.env.OPENCODE_API_KEY;
    const previousFetch = globalThis.fetch;
    process.env.OPENCODE_API_KEY = "synthetic-opencode-key";
    globalThis.fetch = (async (): Promise<Response> =>
      Response.json({
        ...response(),
        truncated: true,
      })) as unknown as typeof fetch;
    try {
      const result = await reviewOnce(new SystemOneReviewerBackend(realConfig));
      expect(result.kind).toBe("escalate");
      expect(result.reason).toContain(SYSTEM_ONE_PARTIAL_REASON);
    } finally {
      globalThis.fetch = previousFetch;
      if (previousKey === undefined) delete process.env.OPENCODE_API_KEY;
      else process.env.OPENCODE_API_KEY = previousKey;
    }
  });
});
