import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createV2ReviewerBackend } from "../src/adapters/opencode/v2/backend-factory.ts";
import { V2ReviewerBackend } from "../src/adapters/opencode/v2/reviewer-backend.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import { DEFAULT_RISK_POLICY } from "../src/modules/config/models/config-risk-policy.ts";
import { ESCALATION_BACKEND_KEYS } from "../src/modules/config/models/live-keys.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import { SystemOneReviewerBackend } from "../src/modules/reviewer/services/backend.ts";
import { config, decision } from "./helpers.ts";
import {
  attemptWithRemaining,
  choice,
  envelope as envelopeOf,
  JEV_ANSWERS,
  REASONING_MODEL,
  response,
  routingConfig,
} from "./system-one/system-one-fixtures.ts";
import {
  answer,
  cleanUpV2ReviewFixtures,
  returns,
  type StubInput,
  v2ReviewFixture,
} from "./v2-review-fixture.ts";

cleanUpV2ReviewFixtures();

/** The reviewer never calls its result tool, so every try is invalid. */
function silent(fixture: ReturnType<typeof v2ReviewFixture>): void {
  fixture.stubs["session.prompt"] = returns({ id: "inbox_review" });
  fixture.stubs["session.context"] = returns(answer());
}

const OUTCOME_KEYS = ["allow", "deny", "escalate"];

const answerOf =
  (outcome: string, confidence = 1) =>
  async (): Promise<unknown> =>
    response({ outcome: choice(outcome, OUTCOME_KEYS, confidence) });

/** One review under `review` as the per-review config, on `remainingMs` of budget. */
async function oneReview(
  backend: SystemOneReviewerBackend,
  review?: ReviewerConfig,
  remainingMs = 60_000,
): Promise<ReviewExecutionResult> {
  const attempt = attemptWithRemaining(remainingMs);
  try {
    return await backend.review(
      envelopeOf(),
      attempt,
      undefined,
      undefined,
      review ? { config: review } : {},
    );
  } finally {
    attempt.close("finished");
  }
}

const startup = (over: Partial<ReviewerConfig>): ReviewerConfig =>
  config({ model: "fixture/reviewer", variant: "max", ...over });

describe("the V2 reviewer backend reads its live keys from the review's config", () => {
  test("without options.config it keeps the startup config", async () => {
    const fixture = v2ReviewFixture({ confidenceThreshold: 0.7 });
    expect((await fixture.review()).kind).toBe("allow");
  });

  test("confidenceThreshold raised between two reviews turns a lower-confidence allow into an escalation", async () => {
    const fixture = v2ReviewFixture({ confidenceThreshold: 0.7 });
    fixture.stubs["session.prompt"] = async (
      input: StubInput,
    ): Promise<unknown> => {
      await fixture.host.tool.execute(decision("allow", { confidence: 0.8 }), {
        sessionID: `${input.sessionID}`,
      });
      return { id: "inbox_review" };
    };
    expect((await fixture.review()).kind).toBe("allow");
    const raised = await fixture.review(undefined, {
      config: startup({ confidenceThreshold: 0.9 }),
    });
    expect(raised.kind).toBe("escalate");
  });

  test("escalationMode manual→deny between two reviews turns a reviewer escalate into a deny", async () => {
    const fixture = v2ReviewFixture({ escalationMode: "manual" });
    silent(fixture);
    expect(await fixture.review()).toMatchObject({
      kind: "escalate",
      escalationDisposition: "manual",
    });
    const next = await fixture.review(undefined, {
      config: startup({ escalationMode: "deny" }),
    });
    expect(next.kind).toBe("deny");
    expect(next.escalationDisposition).toBe("deny");
  });

  test("escalationMode deny→manual leaves a reviewer escalate for a person", async () => {
    const fixture = v2ReviewFixture({ escalationMode: "deny" });
    silent(fixture);
    expect((await fixture.review()).kind).toBe("deny");
    const next = await fixture.review(undefined, {
      config: startup({ escalationMode: "manual" }),
    });
    expect(next).toMatchObject({
      kind: "escalate",
      escalationDisposition: "manual",
    });
  });

  test("a reviewer failure follows the live escalationMode as well", async () => {
    const fixture = v2ReviewFixture({ escalationMode: "manual" });
    fixture.stubs["session.prompt"] = (): Promise<never> =>
      Promise.reject(new Error("synthetic host failure"));
    expect((await fixture.review()).escalationDisposition).toBe("manual");
    const next = await fixture.review(undefined, {
      config: startup({ escalationMode: "deny" }),
    });
    expect(next.escalationDisposition).toBe("deny");
  });

  describe("timeoutMs", () => {
    let timeouts: ReturnType<typeof spyOn>;
    afterEach(() => timeouts?.mockRestore());

    const seen = (): unknown[] =>
      timeouts.mock.calls.map((call: unknown[]) => call[0]);

    type Fixture = ReturnType<typeof v2ReviewFixture>;

    const never = (): Promise<never> => new Promise<never>(() => {});

    const reviewAt = async (
      fixture: Fixture,
      remainingMs = 60_000,
      options?: { config?: ReviewerConfig },
    ): Promise<ReviewExecutionResult> => {
      const attempt = attemptWithRemaining(remainingMs);
      try {
        return await fixture.review(attempt, options);
      } finally {
        attempt.close("finished");
      }
    };

    const HANGING_CALLS = [
      "session.create",
      "session.prompt",
      "session.wait",
      "session.context",
      "mcp.list",
      "model.list",
    ] as const;

    const hang = (fixture: Fixture, name: string): void => {
      if (name === "mcp.list") {
        const answer = fixture.stubs["mcp.list"];
        if (!answer) throw new Error("fixture has no mcp.list stub");
        let calls = 0;
        fixture.stubs["mcp.list"] = async (
          input: StubInput,
        ): Promise<unknown> => {
          calls += 1;
          if (calls === 1) return answer(input);
          return never();
        };
        return;
      }
      fixture.stubs[name] = never;
    };

    test("is the live value on the primary backend", async () => {
      const fixture = v2ReviewFixture({ timeoutMs: 30_000 });
      timeouts = spyOn(AbortSignal, "timeout");
      await reviewAt(fixture, 300_000);
      expect(seen()).toContain(30_000);
      timeouts.mockClear();
      await reviewAt(fixture, 300_000, {
        config: startup({ timeoutMs: 90_000 }),
      });
      expect(seen()).toContain(90_000);
      expect(seen()).not.toContain(30_000);
    });

    test("the escalation backend keeps its own timeout", async () => {
      const fixture = v2ReviewFixture(
        { timeoutMs: 30_000 },
        ESCALATION_BACKEND_KEYS,
      );
      timeouts = spyOn(AbortSignal, "timeout");
      await reviewAt(fixture, 300_000, {
        config: startup({ timeoutMs: 90_000 }),
      });
      expect(seen()).toContain(30_000);
      expect(seen()).not.toContain(90_000);
    });

    test.each(HANGING_CALLS)(
      "a %s that never answers ends the review at timeoutMs",
      async (name) => {
        const fixture = v2ReviewFixture({ timeoutMs: 50 }, undefined, {
          inProcess: true,
        });
        hang(fixture, name);
        const result = await reviewAt(fixture);
        expect(result).toMatchObject({
          kind: "escalate",
          escalationDisposition: "manual",
        });
        expect(result.reason).toContain("timed out after 50 ms");
      },
    );

    test("a reviewer that never answers is denied with onReviewerFailure deny", async () => {
      const fixture = v2ReviewFixture(
        {
          timeoutMs: 50,
          riskPolicy: { ...DEFAULT_RISK_POLICY, onReviewerFailure: "deny" },
        },
        undefined,
        { inProcess: true },
      );
      fixture.stubs["session.wait"] = never;
      const result = await reviewAt(fixture);
      expect(result.kind).toBe("deny");
    });

    test("a review budget below timeoutMs ends as a reviewer failure", async () => {
      const fixture = v2ReviewFixture({ timeoutMs: 30_000 }, undefined, {
        inProcess: true,
      });
      fixture.stubs["session.wait"] = never;
      const result = await reviewAt(fixture, 1_100);
      expect(result).toMatchObject({
        kind: "escalate",
        escalationDisposition: "manual",
      });
      expect(result.reason).toContain("all that reviewBudgetMs left");
    });

    const promptDecisions = async (
      fixture: Fixture,
      ...outcomes: Array<"allow" | "deny">
    ): Promise<void> => {
      fixture.stubs["session.prompt"] = async (
        input: StubInput,
      ): Promise<unknown> => {
        const event = { sessionID: `${input.sessionID}` };
        for (const outcome of outcomes)
          await fixture.host.tool
            .execute(decision(outcome), event)
            .catch(() => {});
        return { id: "inbox_review" };
      };
      fixture.stubs["session.wait"] = never;
    };

    test("a captured denial stands when the turn then times out", async () => {
      const fixture = v2ReviewFixture({ timeoutMs: 50 }, undefined, {
        inProcess: true,
      });
      await promptDecisions(fixture, "deny");
      const result = await reviewAt(fixture);
      expect(result).toMatchObject({
        kind: "deny",
        reason: decision("deny").rationale,
        reviewerOutcome: "deny",
        decisionSource: "llm-reviewer",
      });
      expect(result.reviewSessionID).toMatch(/^ses_/);
    });

    test("a captured denial stands when the host then fails", async () => {
      const fixture = v2ReviewFixture();
      await promptDecisions(fixture, "deny");
      fixture.stubs["session.wait"] = (): Promise<never> =>
        Promise.reject(new Error("synthetic host failure"));
      expect(await reviewAt(fixture)).toMatchObject({
        kind: "deny",
        decisionSource: "llm-reviewer",
      });
    });

    test.each(["session.wait", "session.prompt"] as const)(
      "a captured allow does not stand when the host then fails (%s)",
      async (failing) => {
        const fixture = v2ReviewFixture();
        if (failing === "session.wait") {
          await promptDecisions(fixture, "allow");
          fixture.stubs["session.wait"] = (): Promise<never> =>
            Promise.reject(new Error("synthetic host failure"));
        } else {
          fixture.stubs["session.prompt"] = async (
            input: StubInput,
          ): Promise<never> => {
            await fixture.host.tool.execute(decision("allow"), {
              sessionID: `${input.sessionID}`,
            });
            throw new Error("synthetic host failure");
          };
        }
        const result = await reviewAt(fixture);
        expect(result.kind).toBe("escalate");
        expect(result.reason).toBe(
          "reviewer session call failed (Error): synthetic host failure",
        );
      },
    );

    test("a captured allow does not stand when the review is then cancelled", async () => {
      const fixture = v2ReviewFixture();
      const attempt = new ReviewAttempt("generation_fixture", 5000);
      fixture.stubs["session.wait"] = async (): Promise<unknown> => {
        attempt.close("cancelled");
        return undefined;
      };
      const result = await fixture.review(attempt);
      expect(result.kind).toBe("escalate");
      expect(result.reason).toBe(
        "reviewer session call failed (Error): Review cancelled",
      );
    });

    test.each([
      ["allow", "deny"],
      ["deny", "allow"],
    ] as const)(
      "%s then %s in one answer stays ambiguous",
      async (first, second) => {
        const fixture = v2ReviewFixture();
        await promptDecisions(fixture, first, second);
        fixture.stubs["session.wait"] = async (): Promise<unknown> => undefined;
        const result = await reviewAt(fixture);
        expect(result.kind).toBe("escalate");
        expect(result.reason).toBe(
          "Reviewer returned missing, invalid, or ambiguous output.",
        );
      },
    );

    test("a captured allow does not stand when the turn then times out", async () => {
      const fixture = v2ReviewFixture({ timeoutMs: 50 }, undefined, {
        inProcess: true,
      });
      await promptDecisions(fixture, "allow");
      const result = await reviewAt(fixture);
      expect(result.kind).toBe("escalate");
      expect(result.reason).toContain("timed out after 50 ms");
    });

    test("two captured denials stay ambiguous when the turn then times out", async () => {
      const fixture = v2ReviewFixture({ timeoutMs: 50 }, undefined, {
        inProcess: true,
      });
      await promptDecisions(fixture, "deny", "deny");
      const result = await reviewAt(fixture);
      expect(result.kind).toBe("escalate");
      expect(result.reason).toContain("timed out after 50 ms");
    });

    test("a second try is not cut short by the time the first one took", async () => {
      const fixture = v2ReviewFixture({ timeoutMs: 500 }, undefined, {
        inProcess: true,
      });
      let prompts = 0;
      fixture.stubs["session.prompt"] = async (
        input: StubInput,
      ): Promise<unknown> => {
        prompts += 1;
        await new Promise((resolve) => setTimeout(resolve, 300));
        if (prompts === 2)
          await fixture.host.tool.execute(decision("allow"), {
            sessionID: `${input.sessionID}`,
          });
        return { id: "inbox_review" };
      };
      expect((await reviewAt(fixture)).kind).toBe("allow");
    }, 5000);
  });

  test("a restart key in options.config is ignored", async () => {
    const fixture = v2ReviewFixture({ outputFormat: "json_schema" });
    await fixture.review(undefined, {
      config: startup({ model: "other/model", outputFormat: "text" }),
    });
    const created = fixture.calls.find(([name]) => name === "session.create");
    expect(JSON.stringify(created)).not.toContain("other");
    expect(JSON.stringify(created)).toContain("reviewer");
  });
});

describe("the System One backend reads its live keys from the review's config", () => {
  const SYSTEM_ONE = "opencode/jev-1.13-free";
  const base = (over: Record<string, unknown> = {}): ReviewerConfig =>
    config({ model: SYSTEM_ONE, ...over });

  test("escalationMode follows the review's config for Jev's own escalation", async () => {
    const jev = answerOf("escalate");
    const backend = new SystemOneReviewerBackend(
      base({ escalationMode: "manual" }),
      undefined,
      undefined,
      jev,
    );
    expect(await oneReview(backend)).toMatchObject({
      kind: "escalate",
      escalationDisposition: "manual",
    });
    expect(
      await oneReview(backend, base({ escalationMode: "deny" })),
    ).toMatchObject({
      kind: "deny",
      escalationDisposition: "deny",
    });
  });

  test("escalationMode deny→manual", async () => {
    const backend = new SystemOneReviewerBackend(
      base({ escalationMode: "deny" }),
      undefined,
      undefined,
      answerOf("escalate"),
    );
    expect((await oneReview(backend)).kind).toBe("deny");
    expect(
      (await oneReview(backend, base({ escalationMode: "manual" }))).kind,
    ).toBe("escalate");
  });

  test("a failed hand-off follows the live escalationMode", async () => {
    const failing = (): Promise<ReviewExecutionResult> =>
      Promise.reject(new Error("synthetic reasoning failure"));
    const backend = new SystemOneReviewerBackend(
      base({
        systemOneEscalation: "reasoning-first",
        escalationMode: "manual",
      }),
      failing,
      "openai/gpt-6-luna",
      answerOf("escalate", 0.6),
    );
    expect((await oneReview(backend)).escalationDisposition).toBe("manual");
    expect(
      (await oneReview(backend, base({ escalationMode: "deny" })))
        .escalationDisposition,
    ).toBe("deny");
  });

  test("a hand-off that is out of budget follows the live escalationMode", async () => {
    const backend = new SystemOneReviewerBackend(
      base({
        systemOneEscalation: "reasoning-first",
        escalationMode: "manual",
      }),
      async () => ({
        kind: "deny",
        reason: "x",
        decisionSource: "llm-reviewer",
      }),
      "openai/gpt-6-luna",
      answerOf("escalate", 0.6),
    );
    const live = base({ escalationMode: "deny" });
    const result = await oneReview(backend, live, 1_000);
    expect(result.escalationDisposition).toBe("deny");
  });

  /** A backend whose reasoning reviewer counts its calls. */
  function counted(
    startup: ReviewerConfig,
    jev: () => Promise<unknown>,
  ): { backend: SystemOneReviewerBackend; calls: () => number } {
    let calls = 0;
    const backend = new SystemOneReviewerBackend(
      startup,
      async (): Promise<ReviewExecutionResult> => {
        calls++;
        return { kind: "deny", reason: "x", decisionSource: "llm-reviewer" };
      },
      REASONING_MODEL,
      jev,
    );
    return { backend, calls: () => calls };
  }

  test("systemOneEscalation standard→reasoning-first hands a clear escalation off", async () => {
    const { backend, calls } = counted(
      routingConfig("standard"),
      answerOf("escalate"),
    );
    await oneReview(backend);
    expect(calls()).toBe(0);
    await oneReview(backend, routingConfig("reasoning-first"));
    expect(calls()).toBe(1);
  });

  test("systemOneEscalation reasoning-first→standard stops the hand-off", async () => {
    const { backend, calls } = counted(
      routingConfig("reasoning-first"),
      answerOf("escalate"),
    );
    await oneReview(backend, routingConfig("standard"));
    expect(calls()).toBe(0);
  });

  test("reasoningReviewerAllowStrictness follows the review's config for an uncertain allow", async () => {
    const strict = routingConfig("standard", false, {
      reasoningReviewerAllowStrictness: "strict",
    });
    const permissive = routingConfig("standard", false, {
      reasoningReviewerAllowStrictness: "permissive",
    });
    const allows = async (): Promise<ReviewExecutionResult> => ({
      kind: "allow",
      reason: "The action appears safe.",
      decisionSource: "llm-reviewer",
      reviewerOutcome: "allow",
      decision: {
        version: 2,
        outcome: "allow",
        risk_level: "low",
        user_authorization: "high",
        scope_alignment: "aligned",
        evidence_completeness: "partial",
        rationale: "The action appears safe.",
        confidence: 0.95,
      },
    });
    const backend = new SystemOneReviewerBackend(
      strict,
      allows,
      REASONING_MODEL,
      () => Promise.resolve(response(JEV_ANSWERS.uncertainAllow)),
    );
    expect((await oneReview(backend)).kind).toBe("escalate");
    expect((await oneReview(backend, permissive)).kind).toBe("allow");
  });

  test("systemOneDenialReview sends an uncertain denial to the reasoning reviewer", async () => {
    const { backend, calls } = counted(routingConfig("standard", false), () =>
      Promise.resolve(response(JEV_ANSWERS.uncertainDeny)),
    );
    await oneReview(backend);
    expect(calls()).toBe(0);
    await oneReview(backend, routingConfig("standard", true));
    expect(calls()).toBe(1);
  });

  test("systemOneReasoningThreshold raised keeps a plausible escalation with you", async () => {
    const { backend, calls } = counted(
      routingConfig("standard"),
      answerOf("escalate", 0.6),
    );
    await oneReview(backend);
    expect(calls()).toBe(1);
    await oneReview(
      backend,
      routingConfig("standard", false, { systemOneReasoningThreshold: 0.9 }),
    );
    expect(calls()).toBe(1);
  });

  test("systemOneConfidenceThreshold raised turns a confident-enough allow into an escalation", async () => {
    const backend = new SystemOneReviewerBackend(
      base({ systemOneConfidenceThreshold: 0.4 }),
      undefined,
      undefined,
      answerOf("allow", 0.8),
    );
    expect((await oneReview(backend)).kind).toBe("allow");
    const raised = await oneReview(
      backend,
      base({ systemOneConfidenceThreshold: 0.95 }),
    );
    expect(raised.kind).not.toBe("allow");
  });

  test("timeoutMs bounds the System One call from the review's config", async () => {
    const generic = { providerID: "omniroute", modelIDs: ["decision-1"] };
    const startupConfig = config({
      model: "omniroute/decision-1",
      systemOneProvider: generic,
      timeoutMs: 30_000,
    });
    const backend = new SystemOneReviewerBackend(startupConfig);
    const attempt = attemptWithRemaining(60_000);
    const started = performance.now();
    try {
      const result = await backend.review(
        envelopeOf(),
        attempt,
        undefined,
        undefined,
        {
          config: { ...startupConfig, timeoutMs: 50 },
          resolveCredentials: () => new Promise<never>(() => {}),
        },
      );
      expect(result.reason).toContain("timed out after 50 ms");
      expect(performance.now() - started).toBeLessThan(5000);
    } finally {
      attempt.close("finished");
    }
  });

  test("a restart key in options.config is ignored", async () => {
    const backend = new SystemOneReviewerBackend(
      base({ systemOneConfidenceThreshold: 0.4 }),
      undefined,
      undefined,
      answerOf("allow", 0.8),
    );
    // A live threshold is read; confidenceThreshold is not a System One key.
    const result = await oneReview(
      backend,
      base({ confidenceThreshold: 1, systemOneConfidenceThreshold: 0.4 }),
    );
    expect(result.kind).toBe("allow");
  });
});

describe("the V2 backend factory carries the review's config to both backends", () => {
  test("a System One review's hand-off to the escalation backend follows the live escalationMode", async () => {
    const saved = process.env.OPENCODE_API_KEY;
    delete process.env.OPENCODE_API_KEY;
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "reviewer-isolated-v2-test-"));
    const startupConfig = config({
      model: "opencode/jev-1.13-free",
      escalationReviewer: {
        model: "openai/gpt-6-luna",
        variant: "high",
        outputFormat: "json_schema",
        timeoutMs: 120_000,
      },
      systemOneEscalation: "reasoning-first",
      escalationMode: "manual",
    });
    const target = createV2ReviewerBackend(
      {} as Parameters<typeof createV2ReviewerBackend>[0],
      startupConfig,
      dir,
    );
    const run = (
      review: ReviewerConfig | undefined,
    ): Promise<ReviewExecutionResult> =>
      target.review(
        envelopeOf(),
        new ReviewAttempt("generation", 60_000),
        {} as Parameters<typeof target.review>[2],
        undefined,
        { config: review ?? startupConfig },
      );
    const forwarded = spyOn(V2ReviewerBackend.prototype, "review");
    try {
      expect((await run(undefined)).escalationDisposition).toBe("manual");
      expect(
        (await run({ ...startupConfig, escalationMode: "deny" }))
          .escalationDisposition,
      ).toBe("deny");
      expect(forwarded.mock.calls.length).toBeGreaterThan(0);
      for (const call of forwarded.mock.calls)
        expect(call[4]?.config).toBeDefined();
    } finally {
      forwarded.mockRestore();
      await target.dispose();
      await rm(dir, { recursive: true, force: true });
      if (saved === undefined) delete process.env.OPENCODE_API_KEY;
      else process.env.OPENCODE_API_KEY = saved;
    }
  });
});
