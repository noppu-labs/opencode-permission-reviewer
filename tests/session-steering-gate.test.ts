import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type { UserAuthorization } from "../src/kernel/review-decision.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type {
  PolicyRule,
  ReviewerConfig,
  Strictness,
} from "../src/kernel/reviewer-config.ts";
import type {
  SessionSteering,
  SteeringKind,
} from "../src/kernel/session-steering.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import { setGlobalConfigPathForTests } from "../src/modules/config/services/loader.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import {
  evaluateReview,
  type ReviewEnginePorts,
} from "../src/modules/review/services/review-engine.ts";
import { decision, request, systemOneScores } from "./helpers.ts";
import {
  choice,
  JEV_ANSWERS,
  reasoningAllow,
  routedBackend,
  routingConfig,
} from "./system-one/system-one-fixtures.ts";

const NOT_SHOWN =
  "The reviewer cannot see this whole request, so its approval would not count.";
const FORM_REPLY =
  "The reviewer sees the answer but not the question it belongs to, so its approval would not count.";
const AUTOMATION_RUN =
  "The reviewer cannot see what this automation does, so its approval would not count.";
const NOT_CLEAR =
  "The reviewer would allow this, but did not find that the user clearly asked for it.";
const STEERING_ASK_MESSAGE =
  "This request changes a session or an automation, so the user decides. If the opencode.session or automation tools can do this, use them instead.";
const STEERING_DENY_MESSAGE =
  'This request changes a session or an automation, and escalationMode is "deny", so it is denied. If the opencode.session or automation tools can do this, use them instead.';
const NOT_FULL = "The body of this request is not shown in full.";
const REVIEWER_REASON = "narrow and requested";
const BLOCKED =
  "Automatic approval is blocked: a material part of the pending action was elided, truncated or hidden by secret redaction in the reviewer evidence, so the model judged an incomplete view of the action.";
const AUTH_LEVELS = ["high", "medium", "low", "unknown"];
const KINDS: Record<SteeringKind, true> = {
  model: true,
  agent: true,
  prompt: true,
  command: true,
  synthetic: true,
  "form-reply": true,
  update: true,
  delete: true,
  "inbox-update": true,
  "inbox-delete": true,
  child: true,
  automation: true,
  "automation-update": true,
  "automation-run": true,
};
const STEERING_KINDS = Object.keys(KINDS) as SteeringKind[];

type ReviewPort = (envelope: ReviewEnvelope) => Promise<ReviewExecutionResult>;

interface PortOptions {
  /** Absent: a prompt steering request; null: no steering on the envelope. */
  steering?: SessionSteering | null;
  actionEvidenceComplete?: boolean;
  review?: ReviewExecutionResult | ReviewPort;
}

function steeringOf(kind: SteeringKind): SessionSteering {
  return { kind, ownSession: true, shownInFull: true };
}

function apiRequest(): PermissionRequest {
  return request({ permission: "opencode_api" });
}

function alwaysRule(effect: "deny" | "manual"): PolicyRule {
  return {
    id: "always-deny",
    source: "global",
    effect,
    reason: "rule says deny",
    when: { always: true },
  };
}

function configFor(
  strictness: Strictness,
  overrides: Partial<ReviewerConfig> = {},
): ReviewerConfig {
  return {
    ...DEFAULT_CONFIG,
    sessionSteeringStrictness: strictness,
    ...overrides,
  };
}

function allowResult(
  authorization: UserAuthorization | "none",
): ReviewExecutionResult {
  return {
    kind: "allow",
    reason: REVIEWER_REASON,
    decisionSource: "llm-reviewer",
    ...(authorization === "none"
      ? {}
      : { decision: decision("allow", { user_authorization: authorization }) }),
  };
}

function makePorts(options: PortOptions = {}): {
  ports: ReviewEnginePorts;
  reviewCalls: () => number;
} {
  let calls = 0;
  const steering =
    options.steering === undefined ? steeringOf("prompt") : options.steering;
  return {
    reviewCalls: () => calls,
    ports: {
      collect: async (pending: PermissionRequest): Promise<ReviewEnvelope> => ({
        request: pending,
        directory: "/workspace",
        worktree: "/workspace",
        transcript: "",
        intentHistory: "",
        enrichment: "",
        sshAudit: [],
        actionEvidenceComplete: options.actionEvidenceComplete ?? true,
        ...(steering === null ? {} : { steering }),
      }),
      review: async (envelope: ReviewEnvelope) => {
        calls += 1;
        if (typeof options.review === "function")
          return options.review(envelope);
        return options.review ?? allowResult("high");
      },
      active: () => true,
      auxiliarySession: () => false,
      observe: () => {},
    },
  };
}

async function evaluate(
  strictness: Strictness,
  options: PortOptions = {},
  overrides: Partial<ReviewerConfig> = {},
): Promise<{ result: ReviewExecutionResult; reviewCalls: number }> {
  const harness = makePorts(options);
  const result = await evaluateReview(
    apiRequest(),
    configFor(strictness, overrides),
    harness.ports,
  );
  return { result, reviewCalls: harness.reviewCalls() };
}

type PostRow = [
  name: string,
  strictness: Strictness,
  authorization: UserAuthorization | "none",
  steering: SessionSteering | null | undefined,
  kind: "allow" | "escalate",
];

const POST_ROWS: PostRow[] = [
  ["balanced and high", "balanced", "high", undefined, "allow"],
  ["balanced and medium", "balanced", "medium", undefined, "escalate"],
  ["balanced and low", "balanced", "low", undefined, "escalate"],
  ["balanced and unknown", "balanced", "unknown", undefined, "escalate"],
  ["balanced and no decision", "balanced", "none", undefined, "escalate"],
  ["permissive and high", "permissive", "high", undefined, "allow"],
  ["permissive and medium", "permissive", "medium", undefined, "allow"],
  ["permissive and no decision", "permissive", "none", undefined, "allow"],
  ["balanced without steering and medium", "balanced", "medium", null, "allow"],
];

type BeforeRow = [
  name: string,
  strictness: Strictness,
  steering: SessionSteering | null,
  complete: boolean,
  kind: "allow" | "escalate",
  reason: string,
  reviewCalls: number,
];

const BEFORE_ROWS: BeforeRow[] = [
  [
    "balanced prompt not shown",
    "balanced",
    steeringOf("prompt"),
    false,
    "escalate",
    NOT_SHOWN,
    0,
  ],
  [
    "permissive prompt not shown",
    "permissive",
    steeringOf("prompt"),
    false,
    "escalate",
    NOT_SHOWN,
    0,
  ],
  [
    "balanced form reply",
    "balanced",
    steeringOf("form-reply"),
    true,
    "escalate",
    FORM_REPLY,
    0,
  ],
  [
    "balanced form reply not shown",
    "balanced",
    steeringOf("form-reply"),
    false,
    "escalate",
    NOT_SHOWN,
    0,
  ],
  [
    "permissive form reply",
    "permissive",
    steeringOf("form-reply"),
    true,
    "allow",
    REVIEWER_REASON,
    1,
  ],
  [
    "balanced automation run",
    "balanced",
    steeringOf("automation-run"),
    true,
    "escalate",
    AUTOMATION_RUN,
    0,
  ],
  [
    "balanced automation run not shown",
    "balanced",
    steeringOf("automation-run"),
    false,
    "escalate",
    NOT_SHOWN,
    0,
  ],
  [
    "permissive automation run",
    "permissive",
    steeringOf("automation-run"),
    true,
    "allow",
    REVIEWER_REASON,
    1,
  ],
  [
    "balanced without steering not shown",
    "balanced",
    null,
    false,
    "escalate",
    BLOCKED,
    1,
  ],
];

describe("steering gate", () => {
  const configPath = join(
    tmpdir(),
    "session-steering-gate-test",
    "permission-reviewer.jsonc",
  );
  beforeEach(() => setGlobalConfigPathForTests(configPath));
  afterEach(() => setGlobalConfigPathForTests(undefined));

  describe("after the review", () => {
    test.each(POST_ROWS)(
      "%s",
      async (_name, strictness, authorization, steering, kind) => {
        const { result } = await evaluate(strictness, {
          ...(steering === undefined ? {} : { steering }),
          review: allowResult(authorization),
        });
        expect(result.kind).toBe(kind);
        expect(result.reason).toBe(
          kind === "allow" ? REVIEWER_REASON : NOT_CLEAR,
        );
      },
    );

    test("an escalation by NOT_CLEAR keeps the allow's fields", async () => {
      const scores = systemOneScores();
      const allow: ReviewExecutionResult = {
        ...allowResult("medium"),
        reviewSessionID: "ses_review",
        reviewerModel: "openai/gpt-5.6-luna",
        reviewerEscalatedFrom: {
          model: "opencode/jev-1.13-free",
          reason: "uncertain",
          trigger: "jev-uncertain-allow",
        },
        systemOne: scores,
      };
      const { result } = await evaluate("balanced", { review: allow });
      expect(result).toMatchObject({
        kind: "escalate",
        reason: NOT_CLEAR,
        decisionSource: "deterministic-policy",
        escalationDisposition: "manual",
        decision: allow.decision,
        reviewSessionID: "ses_review",
        reviewerModel: "openai/gpt-5.6-luna",
        reviewerEscalatedFrom: allow.reviewerEscalatedFrom,
        systemOne: scores,
      });
      expect(result.decision).toBe(allow.decision);
    });

    test.each([
      ["manual", "escalate"],
      ["deny", "deny"],
    ] as const)(
      "NOT_CLEAR with escalationMode %s is %s",
      async (escalationMode, kind) => {
        const { result } = await evaluate(
          "balanced",
          { review: allowResult("medium") },
          { escalationMode },
        );
        expect(result).toMatchObject({
          kind,
          reason: NOT_CLEAR,
          decisionSource: "deterministic-policy",
          escalationDisposition: escalationMode,
        });
      },
    );

    test.each([
      ["deny", "The reviewer denied it."],
      ["escalate", "The reviewer wants a person to decide."],
    ] as const)(
      "a reviewer %s in balanced keeps the reviewer's result and reason",
      async (kind, reason) => {
        const { result, reviewCalls } = await evaluate("balanced", {
          review: { kind, reason, decisionSource: "llm-reviewer" },
        });
        expect(result.kind).toBe(kind);
        expect(result.reason).toBe(reason);
        expect(reviewCalls).toBe(1);
      },
    );

    test.each([
      ["child", "high", "allow"],
      ["child", "medium", "escalate"],
      ["automation", "high", "allow"],
      ["automation", "medium", "escalate"],
      ["automation-update", "high", "allow"],
      ["automation-update", "medium", "escalate"],
    ] as const)(
      "balanced treats a reviewed %s request with %s authorization as %s",
      async (kind, authorization, expected) => {
        const { result, reviewCalls } = await evaluate("balanced", {
          steering: steeringOf(kind),
          review: allowResult(authorization),
        });
        expect(result.kind).toBe(expected);
        expect(result.reason).toBe(
          expected === "allow" ? REVIEWER_REASON : NOT_CLEAR,
        );
        expect(reviewCalls).toBe(1);
      },
    );
  });

  describe("before the review", () => {
    test.each(BEFORE_ROWS)(
      "%s",
      async (_name, strictness, steering, complete, kind, reason, expectedCalls) => {
        const { result, reviewCalls } = await evaluate(strictness, {
          steering,
          actionEvidenceComplete: complete,
        });
        expect(result.kind).toBe(kind);
        expect(result.reason).toBe(reason);
        expect(reviewCalls).toBe(expectedCalls);
      },
    );

    test.each(STEERING_KINDS)(
      "strict sends a %s request to the user without a review",
      async (kind) => {
        const { result, reviewCalls } = await evaluate("strict", {
          steering: steeringOf(kind),
        });
        expect(result).toMatchObject({
          kind: "escalate",
          reason: STEERING_ASK_MESSAGE,
          decisionSource: "deterministic-policy",
        });
        expect(reviewCalls).toBe(0);
      },
    );

    test.each(STEERING_KINDS)(
      "strict with escalationMode deny denies a %s request",
      async (kind) => {
        const { result, reviewCalls } = await evaluate(
          "strict",
          { steering: steeringOf(kind) },
          { escalationMode: "deny" },
        );
        expect(result).toMatchObject({
          kind: "deny",
          reason: STEERING_DENY_MESSAGE,
          decisionSource: "deterministic-policy",
        });
        expect(reviewCalls).toBe(0);
      },
    );

    test.each([
      [true, "manual", STEERING_ASK_MESSAGE],
      [false, "manual", `${STEERING_ASK_MESSAGE} ${NOT_FULL}`],
      [false, "deny", STEERING_DENY_MESSAGE],
    ] as const)(
      "strict with shownInFull %s and escalationMode %s names %p",
      async (shownInFull, escalationMode, reason) => {
        const { result } = await evaluate(
          "strict",
          {
            steering: { kind: "prompt", ownSession: true, shownInFull },
          },
          { escalationMode },
        );
        expect(result.reason).toBe(reason);
      },
    );

    test("strict names the strict reason before the view is incomplete", async () => {
      const { result, reviewCalls } = await evaluate("strict", {
        steering: steeringOf("prompt"),
        actionEvidenceComplete: false,
      });
      expect(result).toMatchObject({
        kind: "escalate",
        reason: STEERING_ASK_MESSAGE,
        decisionSource: "deterministic-policy",
      });
      expect(reviewCalls).toBe(0);
    });

    test("strict leaves a request without steering to the reviewer", async () => {
      const { result, reviewCalls } = await evaluate("strict", {
        steering: null,
      });
      expect(result.kind).toBe("allow");
      expect(result.reason).toBe(REVIEWER_REASON);
      expect(reviewCalls).toBe(1);
    });

    test.each([
      ["prompt", false, NOT_SHOWN],
      ["form-reply", true, FORM_REPLY],
      ["automation-run", true, AUTOMATION_RUN],
    ] as const)(
      "escalationMode deny turns a %s steering request into a deny",
      async (kind, complete, reason) => {
        const { result, reviewCalls } = await evaluate(
          "balanced",
          { steering: steeringOf(kind), actionEvidenceComplete: complete },
          { escalationMode: "deny" },
        );
        expect(result).toMatchObject({
          kind: "deny",
          reason,
          decisionSource: "deterministic-policy",
          escalationDisposition: "deny",
        });
        expect(reviewCalls).toBe(0);
      },
    );

    test("a degraded config is named before the steering check", async () => {
      const { result, reviewCalls } = await evaluate(
        "balanced",
        { review: allowResult("medium") },
        { configDegraded: ["x"] },
      );
      expect(result.kind).toBe("escalate");
      expect(result.reason).toStartWith("Automatic approval is disabled");
      expect(result.decisionSource).toBe("deterministic-policy");
      expect(reviewCalls).toBe(1);
    });

    test("an enforced deny rule denies a steering request before the steering check", async () => {
      const { result, reviewCalls } = await evaluate(
        "balanced",
        { actionEvidenceComplete: false },
        {
          enforcementMode: "enforce",
          policyRules: [alwaysRule("deny")],
        },
      );
      expect(result.kind).toBe("deny");
      expect(result.reason).toContain("rule says deny");
      expect(reviewCalls).toBe(0);
    });

    test.each([
      ["deny", "deny"],
      ["manual", "escalate"],
    ] as const)(
      "an enforced %s rule applies to a strict steering request",
      async (effect, kind) => {
        const { result, reviewCalls } = await evaluate(
          "strict",
          { steering: steeringOf("model") },
          {
            enforcementMode: "enforce",
            policyRules: [alwaysRule(effect)],
          },
        );
        expect(result.kind).toBe(kind);
        expect(result.reason).toContain("rule says deny");
        expect(reviewCalls).toBe(0);
      },
    );
  });

  describe("System One in balanced", () => {
    async function evaluateWithSystemOne(
      jev: Record<string, unknown>,
      reasoning: ReviewExecutionResult,
    ): Promise<{ result: ReviewExecutionResult; reasoningCalls: number }> {
      const config = routingConfig("standard", false, {
        sessionSteeringStrictness: "balanced",
      });
      const { backend, calls } = routedBackend(config, jev, async () =>
        Promise.resolve(reasoning),
      );
      const attempt = new ReviewAttempt("generation", 60_000);
      try {
        const result = await evaluateReview(
          apiRequest(),
          config,
          makePorts({
            review: (envelope: ReviewEnvelope) =>
              backend.review(envelope, attempt),
          }).ports,
        );
        return { result, reasoningCalls: calls() };
      } finally {
        attempt.close("finished");
      }
    }

    const MEDIUM_JEV = {
      ...JEV_ANSWERS.cleanAllow,
      user_authorization: choice("medium", AUTH_LEVELS),
    };
    const RATIONALE = "Fine.";
    const ROWS: Array<
      [
        name: string,
        jev: Record<string, unknown>,
        reasoning: ReviewExecutionResult,
        kind: "allow" | "escalate",
        reasoningCalls: number,
      ]
    > = [
      [
        "clean allow with high",
        JEV_ANSWERS.cleanAllow,
        reasoningAllow("sufficient", RATIONALE, "high"),
        "allow",
        0,
      ],
      [
        "clean allow with medium",
        MEDIUM_JEV,
        reasoningAllow("sufficient", RATIONALE, "high"),
        "escalate",
        0,
      ],
      [
        "uncertain allow with reasoning high",
        JEV_ANSWERS.uncertainAllow,
        reasoningAllow("sufficient", RATIONALE, "high"),
        "allow",
        1,
      ],
      [
        "uncertain allow with reasoning medium",
        JEV_ANSWERS.uncertainAllow,
        reasoningAllow("sufficient", RATIONALE, "medium"),
        "escalate",
        1,
      ],
    ];

    test.each(ROWS)("%s", async (_name, jev, reasoning, kind, calls) => {
      const { result, reasoningCalls } = await evaluateWithSystemOne(
        jev,
        reasoning,
      );
      expect(result.kind).toBe(kind);
      if (kind === "escalate") expect(result.reason).toBe(NOT_CLEAR);
      expect(reasoningCalls).toBe(calls);
    });
  });
});
