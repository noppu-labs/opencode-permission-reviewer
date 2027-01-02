import { describe, expect, spyOn, test } from "bun:test";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import { transcriptFloor } from "../src/modules/context/services/evidence-layout.ts";
import * as contextModule from "../src/modules/context/services/prompt/context.ts";
import { buildEvidenceResult } from "../src/modules/context/services/prompt/context.ts";
import {
  buildReviewerPrompt,
  DEFAULT_TENANT_POLICY,
  REVIEWER_SYSTEM_PROMPT,
} from "../src/modules/context/services/prompt/policy.ts";
import { fitToWindow } from "../src/modules/context/services/window-budget.ts";
import {
  contextWindowTokens,
  fitReviewToWindow,
  type ReviewerModelFacts,
} from "../src/modules/review/services/model-window.ts";
import { KEY_BEGIN, KEY_BODY, KEY_END } from "./evidence-redaction-fixtures.ts";
import { config, request } from "./helpers.ts";

const NEWEST = "NEWEST_MESSAGE";
const SHORTENED_REASON =
  "older messages were left out to fit the model's context window";

function envelope(overrides: Partial<ReviewEnvelope> = {}): ReviewEnvelope {
  return {
    request: request(),
    directory: "/repo",
    worktree: "/repo",
    transcript: "",
    intentHistory: "",
    enrichment: "",
    sshAudit: [],
    ...overrides,
  };
}

function completeness(): NonNullable<ReviewEnvelope["evidenceCompleteness"]> {
  return {
    permission: true,
    actor: true,
    lineage: true,
    directUserIntent: true,
    delegatedTask: true,
    purpose: true,
    capability: true,
    repositoryState: true,
    referencedCode: true,
    reasons: [],
    overall: "sufficient",
  };
}

function completeEnvelope(
  overrides: Partial<ReviewEnvelope> = {},
): ReviewEnvelope {
  return envelope({
    actor: {
      agentName: {
        value: undefined,
        source: "unavailable",
        confidence: "unknown",
      },
      mode: { value: undefined, source: "unavailable", confidence: "unknown" },
      profile: {
        value: "unknown",
        source: "unavailable",
        confidence: "unknown",
      },
      sessionID: "ses_main",
      parentSessionID: {
        value: undefined,
        source: "unavailable",
        confidence: "unknown",
      },
      rootSessionID: {
        value: "ses_main",
        source: "session-api",
        confidence: "high",
      },
      delegationDepth: {
        value: 0,
        source: "session-api",
        confidence: "high",
      },
      identityCompleteness: "unknown",
    },
    lineage: {
      origin: "human-root",
      nodes: [],
      rootSessionID: "ses_main",
      depth: 0,
      cycleDetected: false,
      truncated: false,
      missingParents: [],
    },
    intent: {
      directUserIntent: [],
      delegatedTask: [],
      localSessionIntent: [],
      conflictingInstructions: [],
      completeness: "complete",
    },
    evidenceCompleteness: completeness(),
    ...overrides,
  });
}

function promptOf(env: ReviewEnvelope, cfg: ReviewerConfig): string {
  const evidence = buildEvidenceResult(env, cfg);
  return buildReviewerPrompt(
    cfg.policy ?? DEFAULT_TENANT_POLICY,
    evidence.text,
    cfg.outputFormat,
    evidence.pendingAction,
  );
}

function promptLength(env: ReviewEnvelope, cfg: ReviewerConfig): number {
  return REVIEWER_SYSTEM_PROMPT.length + promptOf(env, cfg).length;
}

function limitFor(tokens: number): number {
  return Math.floor(tokens * 0.75 * 3.2);
}

describe("fitToWindow", () => {
  test("leaves a large or unknown window alone", () => {
    const base = config();
    const env = envelope({
      transcript: `${"t".repeat(50_000)} ${NEWEST}`,
    });
    for (const tokens of [
      undefined,
      0,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      128_000,
      200_000,
    ]) {
      expect(fitToWindow(env, base, tokens)).toEqual({});
    }
  });

  test("a short request fits a 16,000-token window unchanged", () => {
    const env = envelope({ transcript: `Run printf safe. ${NEWEST}` });
    expect(fitToWindow(env, config(), 16_000)).toEqual({});
  });

  test.each([32_000, 16_000])(
    "a full transcript fits %d tokens in both formats",
    (tokens) => {
      const command = `echo ${"x".repeat(3_900)}`;
      const req = request({ metadata: { command }, patterns: [command] });
      const intent = `USER: ${"u".repeat(2_990)}`;
      const enrichment = `EVIDENCE ${"e".repeat(5_990)}`;
      const transcript = `${"t".repeat(79_000)} ${NEWEST}`;
      const env = envelope({
        request: req,
        intentHistory: intent,
        enrichment,
        transcript,
      });
      for (const outputFormat of ["json_schema", "text"] as const) {
        const cfg = config({
          outputFormat,
          maxContextChars: 100_000,
          maxPartChars: 2_000,
          maxCommandChars: 4_000,
          maxEnrichmentChars: 6_000,
          maxIntentChars: 3_000,
        });
        const unshortened = promptOf(env, cfg);
        const result = fitToWindow(env, cfg, tokens);
        if (!("transcript" in result) || result.transcript === undefined)
          throw new Error("expected a shortened transcript");
        const fitted = { ...env, transcript: result.transcript };
        const fittedPrompt = promptOf(fitted, cfg);
        expect(result.transcript.length).toBeLessThan(transcript.length);
        expect(promptLength(fitted, cfg)).toBeLessThanOrEqual(limitFor(tokens));
        expect(fittedPrompt).toContain(NEWEST);
        for (const piece of [command, intent, enrichment])
          expect(unshortened).toContain(piece);
        for (const piece of [command, intent, enrichment])
          expect(fittedPrompt).toContain(piece);
        expect(buildEvidenceResult(fitted, cfg).pendingAction).toBe(
          buildEvidenceResult(env, cfg).pendingAction,
        );
        expect(
          limitFor(tokens) - promptLength(fitted, cfg),
        ).toBeLessThanOrEqual(200);
      }
    },
  );

  test("more addedChars leaves less transcript", () => {
    const cfg = config({ maxContextChars: 100_000 });
    const env = envelope({ transcript: `${"t".repeat(80_000)} ${NEWEST}` });
    const without = fitToWindow(env, cfg, 32_000, 0);
    const more = fitToWindow(env, cfg, 32_000, 4_000);
    if (
      !("transcript" in without) ||
      without.transcript === undefined ||
      !("transcript" in more) ||
      more.transcript === undefined
    )
      throw new Error("expected shortened transcripts");
    expect(more.transcript.length).toBeLessThan(without.transcript.length);
    expect(
      promptLength({ ...env, transcript: more.transcript }, cfg) + 4_000,
    ).toBeLessThanOrEqual(limitFor(32_000));
  });

  test("fitting renders at most five times", () => {
    const spy = spyOn(contextModule, "buildEvidenceResult");
    try {
      const env = envelope({ transcript: `${"t".repeat(80_000)} ${NEWEST}` });
      const result = fitToWindow(
        env,
        config({ maxContextChars: 100_000 }),
        16_000,
      );
      expect("transcript" in result).toBe(true);
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(5);
    } finally {
      spy.mockRestore();
    }
  });

  test("exactly fitting with the shortest transcript differs by one character from a refusal", () => {
    const cfg = config({ outputFormat: "text" });
    const floor = transcriptFloor(cfg);
    const tokens = 9_000;
    const limit = limitFor(tokens);
    const base = envelope({ transcript: "t".repeat(floor) });
    const one = envelope({
      ...base,
      enrichment: "e",
    });
    const baseLength = promptLength(one, cfg) - 1;
    const fill = limit - baseLength;
    const exact = envelope({ ...base, enrichment: "e".repeat(fill) });
    expect(promptLength(exact, cfg)).toBe(limit);
    expect(fitToWindow(exact, cfg, tokens)).toEqual({});
    const oneMore = envelope({ ...base, enrichment: "e".repeat(fill + 1) });
    expect(promptLength(oneMore, cfg)).toBe(limit + 1);
    expect(fitToWindow(oneMore, cfg, tokens)).toEqual({
      refusal:
        "This request does not fit the model's context window (9,000 tokens).",
    });
  });

  test.each([
    ["OpenCode 1", 9_600, 12_857],
    ["OpenCode 2", 1_500, 9_482],
  ] as const)(
    "the smallest window under the default policy on %s, which adds %d characters, decides only the text",
    (_name, addedChars, smallest) => {
      const short = envelope({ transcript: `Run printf safe. ${NEWEST}` });
      expect(fitToWindow(short, config(), smallest, addedChars)).toEqual({});
      const long = envelope({
        transcript: `Run printf safe. ${NEWEST}`,
        enrichment: "e".repeat(50_000),
      });
      expect(fitToWindow(long, config(), smallest, addedChars)).toEqual({
        refusal: `This model's context window (${smallest.toLocaleString("en-US")} tokens) is too small for a review.`,
      });
      expect(fitToWindow(long, config(), smallest + 1, addedChars)).toEqual({
        refusal: `This request does not fit the model's context window (${(smallest + 1).toLocaleString("en-US")} tokens).`,
      });
    },
  );

  test("a long policy leaves less room", () => {
    const base = config({
      maxContextChars: 100_000,
      maxPartChars: 2_000,
      maxCommandChars: 4_000,
      maxEnrichmentChars: 6_000,
      maxIntentChars: 3_000,
    });
    const env = envelope({
      request: request({
        metadata: { command: `echo ${"x".repeat(900)}` },
        patterns: [`echo ${"x".repeat(900)}`],
      }),
      intentHistory: `USER: ${"u".repeat(2_990)}`,
      enrichment: `EVIDENCE ${"e".repeat(5_990)}`,
      transcript: `${"t".repeat(40_000)} ${NEWEST}`,
    });
    const ordinary = fitToWindow(env, base, 32_000);
    expect(ordinary).toEqual({});
    const long = fitToWindow(
      env,
      config({ ...base, policy: "p".repeat(20_000) }),
      32_000,
    );
    if (!("transcript" in long) || long.transcript === undefined)
      throw new Error("expected a shortened transcript");
    expect(long.transcript.length).toBeLessThan(env.transcript.length);
  });

  test("a key whose header would be cut stays hidden", () => {
    const keyLines = Array.from({ length: 60 }, () => KEY_BODY).join("\n");
    const transcript = `${"t".repeat(10_000)}\n${KEY_BEGIN}\n${keyLines}\n${KEY_END}\n\nASSISTANT: ${"n".repeat(25_000)} ${NEWEST}`;
    const env = envelope({ transcript });
    const cfg = config();
    const result = fitToWindow(env, cfg, 16_000);
    if (!("transcript" in result) || result.transcript === undefined)
      throw new Error("expected a shortened transcript");
    const prompt = promptOf({ ...env, transcript: result.transcript }, cfg);
    expect(prompt).not.toContain(KEY_BODY);
    expect(result.transcript).not.toContain(KEY_BODY);
  });

  test("redaction across the start of the transcript is a refusal", () => {
    const env = envelope({
      intentHistory: `USER: Look for ${KEY_BEGIN} in the notes, please.`,
      transcript: `ASSISTANT: It ends with ${KEY_END} there.\n${"t".repeat(50_000)}\n${NEWEST}`,
    });
    expect(fitToWindow(env, config(), 16_000)).toEqual({
      refusal:
        "This request does not fit the model's context window (16,000 tokens).",
    });
  });
});

describe("contextWindowTokens", () => {
  test("ignores every value that is not a finite number above zero", () => {
    for (const [context, input, expected] of [
      [0, 10_000, 10_000],
      [64_000, 10_000, 10_000],
      [Number.NaN, 10_000, 10_000],
      [Number.POSITIVE_INFINITY, 10_000, 10_000],
      [-1, 10_000, 10_000],
      [64_000, 0, 64_000],
      [64_000, Number.NaN, 64_000],
      [64_000, Number.POSITIVE_INFINITY, 64_000],
      [0, 0, undefined],
    ] as const)
      expect(contextWindowTokens(context, input)).toBe(expected);
  });
});

describe("fitReviewToWindow", () => {
  test("a failed, thrown or missing lookup leaves the envelope alone", async () => {
    const base = config();
    const transcript = `${"t".repeat(50_000)} ${NEWEST}`;
    for (const facts of [
      (): Promise<ReviewerModelFacts | undefined> => Promise.resolve(undefined),
      (): Promise<ReviewerModelFacts | undefined> =>
        Promise.reject(new Error("lookup failed")),
      (): Promise<ReviewerModelFacts | undefined> => {
        throw new Error("lookup threw");
      },
    ]) {
      const env = envelope({ transcript });
      expect(await fitReviewToWindow(env, base, facts)).toBeUndefined();
      expect(env.transcript).toBe(transcript);
    }
  });

  test("a smaller window shortens the envelope transcript in place and says so", async () => {
    const base = config({ maxContextChars: 100_000 });
    const transcript = `${"t".repeat(80_000)} ${NEWEST}`;
    const env = completeEnvelope({ transcript });
    expect(
      await fitReviewToWindow(env, base, async () => ({
        listed: true,
        contextTokens: 16_000,
        addedChars: 0,
      })),
    ).toBeUndefined();
    expect(env.transcript.length).toBeLessThan(transcript.length);
    expect(env.transcript).toContain(NEWEST);
    expect(env.evidenceCompleteness?.reasons).toEqual([SHORTENED_REASON]);
    expect(promptOf(env, base)).toContain("EVIDENCE_GAPS\n");
    expect(promptOf(env, base)).toContain(SHORTENED_REASON);
    expect(promptLength(env, base)).toBeLessThanOrEqual(limitFor(16_000));
  });

  test("nothing left out adds no reason", async () => {
    const base = config();
    const env = completeEnvelope({
      transcript: `Run printf safe. ${NEWEST}`,
    });
    expect(
      await fitReviewToWindow(env, base, async () => ({
        listed: true,
        contextTokens: 16_000,
        addedChars: 0,
      })),
    ).toBeUndefined();
    expect(env.evidenceCompleteness?.reasons).toEqual([]);
    expect(promptOf(env, base)).not.toContain("EVIDENCE_GAPS");
    expect(promptOf(env, base)).not.toContain(SHORTENED_REASON);
  });

  test("a refusal is returned and the envelope is not changed", async () => {
    const base = config();
    const env = envelope({
      transcript: `${"t".repeat(50_000)} ${NEWEST}`,
      enrichment: "e".repeat(20_000),
    });
    expect(
      await fitReviewToWindow(env, base, async () => ({
        listed: true,
        contextTokens: 8_000,
        addedChars: 0,
      })),
    ).toBe(
      "This model's context window (8,000 tokens) is too small for a review.",
    );
    expect(env.transcript).toBe(`${"t".repeat(50_000)} ${NEWEST}`);
  });
});
