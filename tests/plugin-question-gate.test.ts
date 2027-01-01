import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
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
import type { SessionSteering } from "../src/kernel/session-steering.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import { setGlobalConfigPathForTests } from "../src/modules/config/services/loader.ts";
import { UNUSABLE_GLOBAL_FILE } from "../src/modules/config/services/startup-reasons.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import { buildEvidence } from "../src/modules/context/services/prompt/context.ts";
import { buildReviewerPrompt } from "../src/modules/context/services/prompt/policy.ts";
import {
  ALLOW_NOT_ENOUGH,
  ALLOW_NOT_ENOUGH_DENIED,
  pluginMessageText,
  shownPluginMessage,
} from "../src/modules/review/services/plugin-question-gate.ts";
import {
  evaluateReview,
  type ReviewEnginePorts,
} from "../src/modules/review/services/review-engine.ts";
import { NOT_CLEAR } from "../src/modules/review/services/steering-gate.ts";
import {
  joinPluginMessage,
  PLUGIN_MESSAGE_PREFIX,
} from "../src/modules/status/services/plugin-message.ts";
import * as redaction from "../src/utils/redact.ts";
import { KEY_BEGIN, KEY_BODY, KEY_END } from "./evidence-redaction-fixtures.ts";
import { GITHUB_PAT } from "./fixtures/synthetic-secrets.ts";
import { decision, request } from "./helpers.ts";

const M = "Local guard: confirm.";
const REVIEWER_REASON = "narrow and requested";
const STEERING_ASK_MESSAGE =
  "This request changes a session or an automation, so the user decides. If the opencode.session or automation tools can do this, use them instead.";
const STRICTNESSES: readonly Strictness[] = [
  "strict",
  "balanced",
  "permissive",
];

interface PortOptions {
  pluginQuestion?: string;
  steering?: SessionSteering;
  review?: ReviewExecutionResult | ReviewEnginePorts["review"];
  request?: PermissionRequest;
  actionEvidenceComplete?: boolean;
}

function configFor(
  strictness: Strictness,
  overrides: Partial<ReviewerConfig> = {},
): ReviewerConfig {
  return {
    ...DEFAULT_CONFIG,
    otherPluginAskStrictness: strictness,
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
        ...(options.pluginQuestion === undefined
          ? {}
          : { pluginQuestion: options.pluginQuestion }),
        ...(options.steering === undefined
          ? {}
          : { steering: options.steering }),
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
    options.request ?? request(),
    configFor(strictness, overrides),
    harness.ports,
  );
  return { result, reviewCalls: harness.reviewCalls() };
}

const ALWAYS_DENY: PolicyRule = {
  id: "always-deny",
  source: "global",
  effect: "deny",
  reason: "rule says deny",
  when: { always: true },
};

const NEVER_LOOSER_ROWS = STRICTNESSES.flatMap((strictness) =>
  (
    [
      ["allow high", allowResult("high")],
      ["allow medium", allowResult("medium")],
      ["deny", { kind: "deny", reason: "no", decisionSource: "llm-reviewer" }],
      [
        "escalate",
        { kind: "escalate", reason: "unsure", decisionSource: "llm-reviewer" },
      ],
    ] as const
  ).flatMap(([label, review]) =>
    (["manual", "deny"] as const).map(
      (escalationMode) =>
        [
          `${strictness}, ${label}, escalationMode ${escalationMode}`,
          strictness,
          review,
          escalationMode,
        ] as const,
    ),
  ),
);

describe("plugin question gate", () => {
  const configPath = join(
    tmpdir(),
    "plugin-question-gate-test",
    "permission-reviewer.jsonc",
  );
  beforeEach(() => setGlobalConfigPathForTests(configPath));
  afterEach(() => setGlobalConfigPathForTests(undefined));

  describe("after the review", () => {
    test("strict never counts an approval", async () => {
      const { result, reviewCalls } = await evaluate("strict", {
        pluginQuestion: M,
        review: allowResult("high"),
      });
      expect(result).toMatchObject({
        kind: "escalate",
        reason: ALLOW_NOT_ENOUGH,
        decisionSource: "deterministic-policy",
        escalationDisposition: "manual",
      });
      expect(reviewCalls).toBe(1);
    });

    test("strict counts a denial", async () => {
      const reason = "The reviewer denied it.";
      const { result, reviewCalls } = await evaluate("strict", {
        pluginQuestion: M,
        review: { kind: "deny", reason, decisionSource: "llm-reviewer" },
      });
      expect(result).toMatchObject({
        kind: "deny",
        reason,
        decisionSource: "llm-reviewer",
      });
      expect(reviewCalls).toBe(1);
    });

    test("strict with escalationMode deny denies the approval", async () => {
      const { result, reviewCalls } = await evaluate(
        "strict",
        { pluginQuestion: M, review: allowResult("high") },
        { escalationMode: "deny" },
      );
      expect(result).toMatchObject({
        kind: "deny",
        reason: ALLOW_NOT_ENOUGH_DENIED,
        decisionSource: "deterministic-policy",
        escalationDisposition: "deny",
      });
      expect(reviewCalls).toBe(1);
    });

    test.each([
      ["high", "allow"],
      ["medium", "escalate"],
      ["low", "escalate"],
      ["unknown", "escalate"],
      ["none", "escalate"],
    ] as const)(
      "balanced with %s authorization is %s",
      async (authorization, kind) => {
        const { result, reviewCalls } = await evaluate("balanced", {
          pluginQuestion: M,
          review: allowResult(authorization),
        });
        expect(result.kind).toBe(kind);
        expect(result.reason).toBe(
          kind === "allow" ? REVIEWER_REASON : NOT_CLEAR,
        );
        expect(reviewCalls).toBe(1);
      },
    );

    test("permissive ignores the message", async () => {
      const { result, reviewCalls } = await evaluate("permissive", {
        pluginQuestion: M,
        review: allowResult("medium"),
      });
      expect(result.kind).toBe("allow");
      expect(result.reason).toBe(REVIEWER_REASON);
      expect(reviewCalls).toBe(1);
    });

    test.each(STRICTNESSES)(
      "%s without a message: the allow stands",
      async (strictness) => {
        const { result, reviewCalls } = await evaluate(strictness, {
          review: allowResult("medium"),
        });
        expect(result.kind).toBe("allow");
        expect(result.reason).toBe(REVIEWER_REASON);
        expect(reviewCalls).toBe(1);
      },
    );

    test.each(STRICTNESSES)(
      "no usable model with %s gives the same result with or without the message",
      async (strictness) => {
        const overrides = {
          configDegraded: [UNUSABLE_GLOBAL_FILE.malformed],
        };
        const withMessage = await evaluate(
          strictness,
          { pluginQuestion: M },
          overrides,
        );
        const withoutMessage = await evaluate(strictness, {}, overrides);
        expect(withMessage.result).toEqual(withoutMessage.result);
        expect(withMessage.result.kind).toBe("escalate");
        expect(withMessage.result.reason).toContain(
          "No model reviewed this request",
        );
        expect(withMessage.reviewCalls).toBe(0);
      },
    );

    test("a brake denial wins", async () => {
      const command = "rm -rf /";
      const { result, reviewCalls } = await evaluate("strict", {
        pluginQuestion: M,
        request: request({ metadata: { command }, patterns: [command] }),
      });
      expect(result).toMatchObject({
        kind: "deny",
        decisionSource: "emergency-brake",
      });
      expect(reviewCalls).toBe(0);
    });

    test("an enforced deny rule wins", async () => {
      const { result, reviewCalls } = await evaluate(
        "strict",
        { pluginQuestion: M },
        { enforcementMode: "enforce", policyRules: [ALWAYS_DENY] },
      );
      expect(result.kind).toBe("deny");
      expect(result.reason).toContain("rule says deny");
      expect(reviewCalls).toBe(0);
    });

    test("a session change comes first", async () => {
      const { result, reviewCalls } = await evaluate(
        "strict",
        {
          pluginQuestion: M,
          steering: { kind: "prompt", ownSession: true, shownInFull: true },
        },
        { sessionSteeringStrictness: "strict" },
      );
      expect(result.kind).toBe("escalate");
      expect(result.reason).toBe(STEERING_ASK_MESSAGE);
      expect(reviewCalls).toBe(0);
    });

    const ORDER_ROWS: ReadonlyArray<
      [string, PortOptions, Partial<ReviewerConfig>, string]
    > = [
      [
        "degraded config",
        { pluginQuestion: M },
        { configDegraded: ["the global config is broken"] },
        "Automatic approval is disabled:",
      ],
      [
        "incomplete evidence",
        { pluginQuestion: M, actionEvidenceComplete: false },
        {},
        "Automatic approval is blocked:",
      ],
      [
        "a session change",
        {
          pluginQuestion: M,
          steering: { kind: "prompt", ownSession: true, shownInFull: true },
          review: allowResult("medium"),
        },
        { sessionSteeringStrictness: "balanced" },
        NOT_CLEAR,
      ],
      ["this setting", { pluginQuestion: M }, {}, ALLOW_NOT_ENOUGH],
    ];

    test.each(ORDER_ROWS)(
      "with a plugin message and strict, %s comes first",
      async (_name, options, overrides, expected) => {
        const { result, reviewCalls } = await evaluate(
          "strict",
          options,
          overrides,
        );
        expect(result.kind).toBe("escalate");
        expect(result.reason).toStartWith(expected);
        expect(reviewCalls).toBe(1);
      },
    );

    test.each(NEVER_LOOSER_ROWS)(
      "never looser: %s",
      async (_name, strictness, review, escalationMode) => {
        const without = await evaluate(
          strictness,
          { review },
          { escalationMode },
        );
        const withMessage = await evaluate(
          strictness,
          { pluginQuestion: M, review },
          { escalationMode },
        );
        if (without.result.kind === "allow") {
          const allowed: readonly string[] =
            escalationMode === "deny"
              ? ["allow", "escalate", "deny"]
              : ["allow", "escalate"];
          expect(allowed).toContain(withMessage.result.kind);
        } else {
          expect(withMessage.result.kind).toBe(without.result.kind);
        }
        expect(withMessage.reviewCalls).toBe(1);
      },
    );

    test("the prompt does not hold the message", () => {
      const envelope = (pluginQuestion?: string): ReviewEnvelope => ({
        request: request(),
        directory: "/workspace",
        worktree: "/workspace",
        transcript: "",
        intentHistory: "",
        enrichment: "",
        sshAudit: [],
        ...(pluginQuestion === undefined ? {} : { pluginQuestion }),
      });
      const withMessage = buildEvidence(envelope(M), DEFAULT_CONFIG);
      const withoutMessage = buildEvidence(envelope(), DEFAULT_CONFIG);
      expect(withMessage).toBe(withoutMessage);
      const withPrompt = buildReviewerPrompt(
        "Never export secrets.",
        withMessage,
        "text",
        "printf safe",
      );
      expect(withPrompt).toBe(
        buildReviewerPrompt(
          "Never export secrets.",
          withoutMessage,
          "text",
          "printf safe",
        ),
      );
      expect(withPrompt).not.toContain("Local guard");
    });
  });

  describe("pluginMessageText", () => {
    test("a very long message reaches redaction shortened to at most 16,001 characters", () => {
      const spy = spyOn(redaction, "redactSecrets").mockImplementation(
        (value: string): string => value,
      );
      try {
        const text = pluginMessageText("word ".repeat(40_000));
        expect(text).toBeDefined();
        const received = String(spy.mock.calls[0]?.[0] ?? "");
        expect(received.length).toBeLessThanOrEqual(16_001);
      } finally {
        spy.mockRestore();
      }
    });

    test("a made-up three-part token of 6,400 characters without a space leaves nothing of itself", () => {
      const token = `eyJ${"a".repeat(2_130)}.eyJ${"b".repeat(2_130)}.${"c".repeat(2_132)}`;
      expect(token).toHaveLength(6_400);
      const text = pluginMessageText(token);
      expect(text).toBe("[REDACTED:jwt]");
      for (let index = 0; index <= token.length - 4; index += 1)
        expect(text).not.toContain(token.slice(index, index + 4));
    });

    test("a URL with a password of 5,000 characters is redacted", () => {
      const password = "p".repeat(5_000);
      const text = pluginMessageText(`https://user:${password}@example.com`);
      expect(text).toBe("https://[REDACTED:userinfo]@example.com");
      expect(text).not.toContain(password);
    });

    test("a last word longer than 512 characters across the limit leaves nothing of it", () => {
      const word = "a".repeat(16_800);
      expect(
        pluginMessageText(`Push to https://user:${word}@example.com ok?`),
      ).toBe("Push to…");
    });

    test.each([
      ["a newline", "\n"],
      ["a tab", "\t"],
    ])("white space at the cut can be %s", (_name, gap) => {
      const spy = spyOn(redaction, "redactSecrets").mockImplementation(
        (value: string): string => value,
      );
      try {
        const kept = "a".repeat(15_990);
        const text = pluginMessageText(`${kept}${gap}${"b".repeat(100)}`);
        expect(String(spy.mock.calls[0]?.[0] ?? "")).toBe(`${kept}…`);
        expect(text).toBe(`${"a".repeat(299)}…`);
      } finally {
        spy.mockRestore();
      }
    });

    test("a message of exactly 16,000 characters keeps its last word", () => {
      const spy = spyOn(redaction, "redactSecrets").mockImplementation(
        (value: string): string => value,
      );
      try {
        const message = `${"word ".repeat(3_199)}final`;
        expect(message).toHaveLength(16_000);
        pluginMessageText(message);
        expect(spy.mock.calls[0]?.[0]).toBe(message);
      } finally {
        spy.mockRestore();
      }
    });

    test("one word of 20,000 characters keeps its start, less 512", () => {
      const spy = spyOn(redaction, "redactSecrets").mockImplementation(
        (value: string): string => value,
      );
      try {
        const text = pluginMessageText("z".repeat(20_000));
        expect(String(spy.mock.calls[0]?.[0] ?? "")).toBe(
          `${"z".repeat(15_488)}…`,
        );
        expect(text).toBe(`${"z".repeat(299)}…`);
      } finally {
        spy.mockRestore();
      }
    });

    test("a made-up token across the 16,000-character cut leaves nothing of itself before redaction", () => {
      const token = `madeUpToken${"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".repeat(2)}abcdefghijklmnopq`;
      expect(token).toHaveLength(100);
      const spy = spyOn(redaction, "redactSecrets").mockImplementation(
        (value: string): string => value,
      );
      try {
        const text = pluginMessageText(`${"word ".repeat(3_190)}${token} tail`);
        expect(text).toBeDefined();
        const received = String(spy.mock.calls[0]?.[0] ?? "");
        expect(received).not.toContain(token.slice(0, 40));
        for (let index = 0; index <= token.length - 4; index += 1)
          expect(received).not.toContain(token.slice(index, index + 4));
      } finally {
        spy.mockRestore();
      }
    });

    test("a single long word keeps its start and stays a message", async () => {
      expect(pluginMessageText("x".repeat(5_000))).toBe(`${"x".repeat(299)}…`);
      const { result } = await evaluate("strict", {
        pluginQuestion: "x".repeat(5_000),
        review: allowResult("high"),
      });
      expect(result).toMatchObject({
        kind: "escalate",
        reason: ALLOW_NOT_ENOUGH,
      });
    });

    test("a long message without spaces keeps its start", () => {
      expect(pluginMessageText("中".repeat(4_500))).toBe(
        `${"中".repeat(299)}…`,
      );
    });

    test("a long message with a short start keeps the start", () => {
      expect(
        pluginMessageText(`Confirm the release: ${"x".repeat(5_000)}`),
      ).toBe(`Confirm the release: ${"x".repeat(278)}…`);
    });

    test("spaces before the text are trimmed before the cut", () => {
      expect(pluginMessageText(`${" ".repeat(5_000)}kept`)).toBe("kept");
    });

    test("5,000 spaces and 3,000 colour codes before a text still show the text", () => {
      expect(
        pluginMessageText(
          `${" ".repeat(5_000)}${"\u001b[31m".repeat(3_000)}kept`,
        ),
      ).toBe("kept");
    });

    test("a token across the 16,000-character cut leaves nothing of itself", () => {
      const text = pluginMessageText(
        `${"word ".repeat(3_190)}${GITHUB_PAT} tail`,
      );
      expect(text).toBeDefined();
      expect(text?.endsWith("…")).toBe(true);
      expect(text).not.toContain("ghp_");
      for (let index = 0; index <= GITHUB_PAT.length - 4; index += 1)
        expect(text).not.toContain(GITHUB_PAT.slice(index, index + 4));
    });

    test("a private key across the 16,000-character cut is redacted", () => {
      const message = `${KEY_BEGIN}\n${KEY_BODY}\n${"A".repeat(16_000)}`;
      const text = pluginMessageText(message);
      expect(text).toBe("[REDACTED:pem]");
      expect(text).not.toContain("PRIVATE KEY");
    });

    test("a long message with a secret is stored redacted", () => {
      const message = `${"x".repeat(280)} ${GITHUB_PAT}`;
      const start = message.indexOf(GITHUB_PAT);
      const end = start + GITHUB_PAT.length;
      expect(start).toBeLessThan(300);
      expect(end).toBeGreaterThan(300);
      const text = pluginMessageText(message);
      expect(text).toBeDefined();
      expect(text).toContain("[REDACTED:github]");
      for (let index = 0; index <= GITHUB_PAT.length - 4; index += 1)
        expect(text).not.toContain(GITHUB_PAT.slice(index, index + 4));
    });

    test("a coloured message is cleaned and redacted", () => {
      const text = pluginMessageText(`\u001b[31m${GITHUB_PAT}\u001b[0m`);
      expect(text).toBeDefined();
      expect(text).toContain("[REDACTED:github]");
      expect(text).not.toContain(GITHUB_PAT);
      expect(text).not.toContain("\u001b[31m");
    });

    test("a message with invisible characters is cleaned and redacted", () => {
      for (const invisible of [
        "\u200b",
        "\u0007",
        "\u3164",
        "\u2800",
        "\u{E0100}",
        "\u{E01EF}",
      ]) {
        const message = `${GITHUB_PAT.slice(0, 10)}${invisible}${GITHUB_PAT.slice(10)}`;
        const text = pluginMessageText(message);
        expect(text).toBeDefined();
        expect(text).toContain("[REDACTED:github]");
        expect(text).not.toContain(GITHUB_PAT);
        expect(text).not.toContain(invisible);
      }
    });

    test("a multi-line private key is redacted", () => {
      const text = pluginMessageText(
        `key:\n${KEY_BEGIN}\n${KEY_BODY}\n${KEY_END}\nend`,
      );
      expect(text).toBe("key: [REDACTED:pem] end");
    });

    test("tabs and line breaks become one space", () => {
      expect(pluginMessageText("a\tb\nc\r\nd")).toBe("a b c d");
    });

    test("vertical tab, form feed and U+0085 become one space", () => {
      expect(pluginMessageText("a\vb\fc\u0085d")).toBe("a b c d");
    });

    test("shortens the message to one line of at most 300 characters", () => {
      const text = pluginMessageText(`a\n\u001b[31m${"x".repeat(400)}`);
      expect(text).toBeDefined();
      expect(text?.length).toBeLessThanOrEqual(300);
      expect(text).not.toContain("\n");
    });

    test("an emoji at the cut leaves no half character", () => {
      const before = "a".repeat(298);
      expect(pluginMessageText(`${before}😀`)).toBe(`${before}😀`);
      expect(pluginMessageText(`${before}😀b`)).toBe(`${before}…`);
      expect(pluginMessageText(`${"a".repeat(299)}😀`)).toBe(
        `${"a".repeat(299)}…`,
      );
    });

    test("a joined emoji loses its invisible joiners and keeps its people", () => {
      expect(pluginMessageText("👨\u200d👩\u200d👧")).toBe("👨👩👧");
    });

    test("a blank message is undefined", () => {
      for (const blank of ["", "   ", "\u001b\u0007\n\t", "\u0000"])
        expect(pluginMessageText(blank)).toBeUndefined();
    });

    test("not a string is undefined", () => {
      for (const value of [undefined, null, 7, {}, ["x"]])
        expect(pluginMessageText(value)).toBeUndefined();
    });
  });

  describe("joinPluginMessage", () => {
    test("puts the message behind our reason, bounded to 1,600 characters", () => {
      const joined = joinPluginMessage("r".repeat(2_000), M);
      expect(joined).toBe(`${"r".repeat(1_599)}…${PLUGIN_MESSAGE_PREFIX}${M}`);
    });

    test("leaves our reason unchanged without a message", () => {
      expect(joinPluginMessage("R.", undefined)).toBe("R.");
    });
  });

  describe("shownPluginMessage", () => {
    const asked: ReviewExecutionResult = {
      kind: "escalate",
      reason: "R.",
      escalationDisposition: "manual",
    };

    test("returns the message for a question", () => {
      expect(shownPluginMessage(asked, M)).toBe(M);
    });

    test("returns nothing without a message or for another kind of result", () => {
      expect(shownPluginMessage(asked, undefined)).toBeUndefined();
      const allow: ReviewExecutionResult = { kind: "allow", reason: "R." };
      const deny: ReviewExecutionResult = { kind: "deny", reason: "R." };
      const superseded: ReviewExecutionResult = {
        kind: "escalate",
        reason:
          "Request already answered manually; automatic review superseded.",
        decisionSource: "manual-superseded",
      };
      expect(shownPluginMessage(allow, M)).toBeUndefined();
      expect(shownPluginMessage(deny, M)).toBeUndefined();
      expect(shownPluginMessage(superseded, M)).toBeUndefined();
    });

    test("a deny by escalationMode gets no message", () => {
      const denied: ReviewExecutionResult = {
        ...asked,
        kind: "deny",
        escalationDisposition: "deny",
      };
      expect(shownPluginMessage(denied, M)).toBeUndefined();
    });
  });
});
