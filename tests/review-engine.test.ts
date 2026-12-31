import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type {
  PolicyRule,
  ReviewerConfig,
} from "../src/kernel/reviewer-config.ts";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import { setGlobalConfigPathForTests } from "../src/modules/config/services/loader.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import { PROTECTED_CONFIG_REASON } from "../src/modules/review/services/protected-config.ts";
import {
  evaluateReview,
  type ReviewEnginePorts,
} from "../src/modules/review/services/review-engine.ts";
import { decision, request } from "./helpers.ts";

const SUPERSEDED: ReviewExecutionResult = {
  kind: "escalate",
  reason: "Request already answered manually; automatic review superseded.",
  decisionSource: "manual-superseded",
};

const ALLOW: ReviewExecutionResult = {
  kind: "allow",
  reason: "narrow and requested",
  decision: decision("allow"),
  decisionSource: "llm-reviewer",
};

function envelopeFor(
  pending: PermissionRequest,
  overrides: Partial<ReviewEnvelope> = {},
): ReviewEnvelope {
  return {
    request: pending,
    directory: "/workspace",
    worktree: "/workspace",
    transcript: "",
    intentHistory: "",
    enrichment: "",
    sshAudit: [],
    ...overrides,
  };
}

interface PortOptions {
  /** 1-based call of `active()` that answers false; every other call is true. */
  inactiveAt?: number;
  envelope?: Partial<ReviewEnvelope>;
  review?: ReviewExecutionResult;
  /** When set, the port answers it after logging the call. */
  refusal?: string;
}

/** Fake ports that log each call in order, so the tests pin the call sequence. */
function loggedPorts(
  log: string[],
  options: PortOptions = {},
): ReviewEnginePorts {
  let activeCalls = 0;
  return {
    ...(options.refusal === undefined
      ? {}
      : {
          refusal: async (): Promise<string | undefined> => {
            log.push("refusal");
            return options.refusal;
          },
        }),
    active: (): boolean => {
      activeCalls += 1;
      log.push(`active ${activeCalls}`);
      return activeCalls !== options.inactiveAt;
    },
    auxiliarySession: (sessionID: string): boolean => {
      log.push(`auxiliarySession ${sessionID}`);
      return false;
    },
    collect: async (pending: PermissionRequest): Promise<ReviewEnvelope> => {
      log.push("collect");
      return envelopeFor(pending, options.envelope);
    },
    review: async (
      envelope: ReviewEnvelope,
    ): Promise<ReviewExecutionResult> => {
      log.push(`review ${envelope.policyTrace?.finalRoute}`);
      return options.review ?? ALLOW;
    },
    observe: (envelope: ReviewEnvelope): void => {
      log.push(`observe ${envelope.policyTrace?.finalRoute}`);
    },
  };
}

function enforcing(effect: PolicyRule["effect"]): ReviewerConfig {
  return {
    ...DEFAULT_CONFIG,
    enforcementMode: "enforce",
    policyRules: [
      {
        id: `always-${effect}`,
        source: "global",
        effect,
        reason: `rule says ${effect}`,
        when: { always: true },
      },
    ],
  };
}

describe("evaluateReview", () => {
  const FULL_SEQUENCE = [
    "active 1",
    "auxiliarySession ses_main",
    "collect",
    "active 2",
    "observe review",
    "active 3",
    "review review",
    "active 4",
  ];

  test.each([
    [1, 1],
    [2, 4],
    [3, 6],
    [4, 8],
  ])(
    "active() answering false at call %d supersedes after the first %d port calls",
    async (inactiveAt, calls) => {
      const log: string[] = [];
      const result = await evaluateReview(
        request(),
        DEFAULT_CONFIG,
        loggedPorts(log, { inactiveAt }),
      );
      expect(result).toEqual(SUPERSEDED);
      expect(log).toEqual(FULL_SEQUENCE.slice(0, calls));
    },
  );

  test("an active review calls every port once, in order, and returns the reviewer's allow", async () => {
    const log: string[] = [];
    const result = await evaluateReview(
      request(),
      DEFAULT_CONFIG,
      loggedPorts(log),
    );
    expect(result).toEqual(ALLOW);
    expect(log).toEqual(FULL_SEQUENCE);
  });

  test("an enforce-mode allow route does not short-circuit: the reviewer still runs", async () => {
    const log: string[] = [];
    const result = await evaluateReview(
      request(),
      enforcing("allow"),
      loggedPorts(log),
    );
    expect(result).toEqual(ALLOW);
    expect(log).toEqual([
      "active 1",
      "auxiliarySession ses_main",
      "collect",
      "active 2",
      "observe allow",
      "active 3",
      "review allow",
      "active 4",
    ]);
  });

  test.each([
    ["deny", { kind: "deny" }],
    ["manual", { kind: "escalate", escalationDisposition: "manual" }],
  ] as const)(
    "an enforce-mode %s route returns before the third active() check",
    async (effect, expected) => {
      const log: string[] = [];
      const result = await evaluateReview(
        request(),
        enforcing(effect),
        loggedPorts(log),
      );
      expect(result).toMatchObject({
        ...expected,
        reason: `Declarative policy route: ${effect}. rule says ${effect}`,
        decisionSource: "deterministic-policy",
      });
      expect(log).toEqual([
        "active 1",
        "auxiliarySession ses_main",
        "collect",
        "active 2",
        `observe ${effect}`,
      ]);
    },
  );

  test.each([
    ["manual", "escalate"],
    ["deny", "deny"],
  ] as const)(
    "a truncated command analysis escalates without a reviewer call (escalationMode %s)",
    async (escalationMode, kind) => {
      const log: string[] = [];
      const result = await evaluateReview(
        request(),
        { ...DEFAULT_CONFIG, escalationMode },
        loggedPorts(log, {
          envelope: {
            parsedCommand: {
              ...parseCommand("printf safe"),
              analysisTruncated: true,
            },
          },
        }),
      );
      expect(result).toMatchObject({
        kind,
        escalationDisposition: escalationMode,
        decisionSource: "deterministic-policy",
      });
      expect(result.reason).toContain(
        "exceeded the static analysis depth or expansion budget",
      );
      expect(log).toEqual([
        "active 1",
        "auxiliarySession ses_main",
        "collect",
        "active 2",
        "observe review",
        "active 3",
      ]);
    },
  );

  test("a degraded-config gate on an allow without a decision keeps only the defined reviewer fields", async () => {
    const result = await evaluateReview(
      request(),
      { ...DEFAULT_CONFIG, configDegraded: ["global config is malformed"] },
      loggedPorts([], {
        review: {
          kind: "allow",
          reason: "fine",
          reviewSessionID: "ses_review",
          decisionSource: "llm-reviewer",
        },
      }),
    );
    expect(result).toEqual({
      kind: "escalate",
      reason:
        "Automatic approval is disabled: the reviewer configuration is degraded (global config is malformed). Fix the trusted config to restore auto-approval; restart OpenCode if approval stays off after the fix.",
      reviewSessionID: "ses_review",
      decisionSource: "deterministic-policy",
      escalationDisposition: "manual",
    });
  });

  const POLICY_RESTART =
    "policyRules was invalid when OpenCode started; restart OpenCode to load the current config";
  const FIX =
    "Fix the trusted config to restore auto-approval; restart OpenCode if approval stays off after the fix.";
  test.each([
    [[POLICY_RESTART], "Restart OpenCode to restore auto-approval."],
    [[POLICY_RESTART, "global config is malformed"], FIX],
    [
      ["1 policy rule(s) from the global config were dropped by validation"],
      FIX,
    ],
    [["global config enforcementMode is invalid and was ignored"], FIX],
  ])(
    "%j blocks an approval and says what restores it",
    async (entries, fix) => {
      const result = await evaluateReview(
        request(),
        { ...DEFAULT_CONFIG, configDegraded: entries },
        loggedPorts([]),
      );
      expect(result.reason).toEndWith(`(${entries.join("; ")}). ${fix}`);
    },
  );

  test("an unusable file is named before a carried invalid model", async () => {
    const file = "global config file is malformed and was ignored";
    const result = await evaluateReview(
      request(),
      {
        ...DEFAULT_CONFIG,
        configDegraded: [
          "global config model is invalid and was ignored",
          file,
        ],
      },
      loggedPorts([]),
    );
    expect(result.reason).toBe(
      `No model reviewed this request: ${file}. Fix the global config file; restart OpenCode if approval stays off after the fix.`,
    );
  });

  describe("with an invalid model", () => {
    const INVALID = "global config model is invalid and was ignored";
    const invalid = (more: Partial<ReviewerConfig> = {}): ReviewerConfig => ({
      ...DEFAULT_CONFIG,
      ...more,
      configDegraded: ["another reason", INVALID],
    });
    const neverReviewed = (log: string[]): void =>
      expect(log.filter((entry) => entry.startsWith("review "))).toEqual([]);

    test.each([
      ["manual", "escalate"],
      ["deny", "deny"],
    ] as const)(
      "no model is called and escalationMode %s decides",
      async (escalationMode, kind) => {
        const log: string[] = [];
        const result = await evaluateReview(
          request(),
          invalid({ escalationMode }),
          loggedPorts(log),
        );
        expect(result).toEqual({
          kind,
          reason:
            'No model reviewed this request: global config model is invalid and was ignored. Set model to "session" or a provider/model ID in the trusted config, or remove the setting; restart OpenCode if approval stays off after the fix.',
          decisionSource: "failure-safe",
          escalationDisposition: escalationMode,
        });
        expect(log).toEqual(FULL_SEQUENCE.slice(0, 6));
      },
    );

    test.each([
      "inline config model is invalid and was ignored",
      "the model was invalid when OpenCode started; restart OpenCode to load the current config",
      "the model and policyRules were invalid when OpenCode started; restart OpenCode to load the current config",
      "the global config file was unusable when OpenCode started; restart OpenCode to load the current config",
      "global config file is malformed and was ignored",
      "global config file exists but could not be read",
    ])("%j skips the model too", async (entry) => {
      const log: string[] = [];
      const result = await evaluateReview(
        request(),
        { ...DEFAULT_CONFIG, configDegraded: [entry] },
        loggedPorts(log),
      );
      expect(result.reason).toContain(entry);
      expect(result.reason).toContain("restart OpenCode");
      expect(result.reason).not.toContain("Fix the trusted config");
      neverReviewed(log);
    });

    test.each([
      "global config file is missing or unusable since it was last read; the last good live settings stay in force",
      "project config file is missing or unusable since it was last read; the last good live settings stay in force",
      "1 policy rule(s) from the global config were dropped by validation",
      "policyRules was invalid when OpenCode started; restart OpenCode to load the current config",
      'global config escalationMode "the model was invalid when OpenCode started; restart OpenCode to load the current config" is invalid and was ignored',
    ])("%j still lets the model review, without approving", async (entry) => {
      const log: string[] = [];
      const result = await evaluateReview(
        request(),
        { ...DEFAULT_CONFIG, configDegraded: [entry] },
        loggedPorts(log),
      );
      expect(result.kind).toBe("escalate");
      expect(result.reason).toContain("Automatic approval is disabled");
      expect(log).toContain("review review");
    });

    test("the emergency brake still denies first", async () => {
      const command = "rm -rf /";
      const log: string[] = [];
      const result = await evaluateReview(
        request({ metadata: { command }, patterns: [command] }),
        invalid(),
        loggedPorts(log),
      );
      expect(result).toMatchObject({
        kind: "deny",
        decisionSource: "emergency-brake",
      });
      neverReviewed(log);
    });

    test.each([
      ["deny", "deny"],
      ["manual", "escalate"],
    ] as const)("an enforce-mode %s route still wins", async (effect, kind) => {
      const log: string[] = [];
      const result = await evaluateReview(
        request(),
        invalid(enforcing(effect)),
        loggedPorts(log),
      );
      expect(result).toMatchObject({
        kind,
        reason: `Declarative policy route: ${effect}. rule says ${effect}`,
      });
      neverReviewed(log);
    });

    test("the static-analysis gate still gives its own reason", async () => {
      const log: string[] = [];
      const result = await evaluateReview(
        request(),
        invalid(),
        loggedPorts(log, {
          envelope: {
            parsedCommand: {
              ...parseCommand("printf safe"),
              analysisTruncated: true,
            },
          },
        }),
      );
      expect(result.reason).toContain("static analysis depth");
      neverReviewed(log);
    });
  });

  test("an empty degraded list leaves the allow untouched", async () => {
    const result = await evaluateReview(
      request(),
      { ...DEFAULT_CONFIG, configDegraded: [] },
      loggedPorts([]),
    );
    expect(result).toEqual(ALLOW);
  });

  test("an unavailable verified ssh script adds the script guidance to an escalation", async () => {
    const pending = request({
      metadata: { command: "ssh host.invalid 'bash -s'" },
      patterns: ["ssh host.invalid 'bash -s'"],
    });
    const result = await evaluateReview(
      pending,
      DEFAULT_CONFIG,
      loggedPorts([], {
        envelope: {
          verifiedScript: {
            sha256: "0".repeat(64),
            destination: "host.invalid",
            shell: "bash",
            status: "unavailable",
            text: "",
          },
        },
        review: { kind: "escalate", reason: "needs a look" },
      }),
    );
    expect(result).toEqual({
      kind: "escalate",
      reason:
        "needs a look To inspect this script, stage its exact bytes locally and generate a hash-checked SSH command with opencode-permission-reviewer script command --file PATH --host HOST.",
      escalationDisposition: "manual",
    });
  });

  test("the brake follows the config it is given", async () => {
    const wipe = request({
      metadata: { command: "rm -rf /" },
      patterns: ["rm -rf /"],
    });
    const braked = await evaluateReview(wipe, DEFAULT_CONFIG, loggedPorts([]));
    expect(braked).toMatchObject({
      kind: "deny",
      decisionSource: "emergency-brake",
    });
    const relaxed = await evaluateReview(
      wipe,
      {
        ...DEFAULT_CONFIG,
        emergencyBrake: {
          ...DEFAULT_CONFIG.emergencyBrake,
          rules: {
            ...DEFAULT_CONFIG.emergencyBrake.rules,
            systemDestruction: false,
          },
        },
      },
      loggedPorts([]),
    );
    expect(relaxed.decisionSource).not.toBe("emergency-brake");
  });

  describe("agent requests touching the global config", () => {
    const configPath = join(
      tmpdir(),
      "review-engine-test",
      "permission-reviewer.jsonc",
    );
    const edit = request({
      permission: "edit",
      patterns: ["src/x.ts"],
      metadata: { filepath: configPath },
      always: [],
    });

    beforeEach(() => setGlobalConfigPathForTests(configPath));
    afterEach(() => setGlobalConfigPathForTests(undefined));

    test.each([
      ["manual", "escalate"],
      ["deny", "deny"],
    ] as const)(
      "an edit of it goes to the user without a review (escalationMode %s)",
      async (escalationMode, kind) => {
        const log: string[] = [];
        const result = await evaluateReview(
          edit,
          { ...DEFAULT_CONFIG, escalationMode },
          loggedPorts(log),
        );
        expect(result).toMatchObject({
          kind,
          reason: `${PROTECTED_CONFIG_REASON} It names the config file.`,
          escalationDisposition: escalationMode,
          decisionSource: "deterministic-policy",
        });
        expect(log).toEqual([
          "active 1",
          "auxiliarySession ses_main",
          "collect",
          "active 2",
          "observe review",
          "active 3",
        ]);
      },
    );

    test("enforce mode routes it the same way", async () => {
      const log: string[] = [];
      const result = await evaluateReview(
        edit,
        { ...DEFAULT_CONFIG, enforcementMode: "enforce" },
        loggedPorts(log),
      );
      expect(result).toMatchObject({
        kind: "escalate",
        reason: `${PROTECTED_CONFIG_REASON} It names the config file.`,
        decisionSource: "deterministic-policy",
      });
      expect(log).not.toContain("review review");
    });

    test("an enforce-mode deny rule still denies it", async () => {
      const log: string[] = [];
      const result = await evaluateReview(
        edit,
        enforcing("deny"),
        loggedPorts(log),
      );
      expect(result).toMatchObject({
        kind: "deny",
        decisionSource: "deterministic-policy",
      });
      expect(result.reason).not.toContain(PROTECTED_CONFIG_REASON);
      expect(log).toContain("observe deny");
      expect(log.some((entry) => entry.startsWith("review "))).toBe(false);
    });

    test("a preflight denial still wins over it", async () => {
      const log: string[] = [];
      const result = await evaluateReview(
        edit,
        DEFAULT_CONFIG,
        loggedPorts(log, {
          envelope: { preflightDenial: "unreadable evidence" },
        }),
      );
      expect(result).toMatchObject({
        kind: "deny",
        reason: "unreadable evidence",
        decisionSource: "deterministic-policy",
      });
      expect(log.some((entry) => entry.startsWith("review "))).toBe(false);
    });

    test("the emergency brake still denies first", async () => {
      const command = `rm -rf / # ${configPath}`;
      const result = await evaluateReview(
        request({ metadata: { command }, patterns: [command] }),
        DEFAULT_CONFIG,
        loggedPorts([]),
      );
      expect(result).toMatchObject({
        kind: "deny",
        decisionSource: "emergency-brake",
      });
    });

    test("with protectedConfigEscalation false, the reviewer decides", async () => {
      const log: string[] = [];
      const result = await evaluateReview(
        edit,
        { ...DEFAULT_CONFIG, protectedConfigEscalation: false },
        loggedPorts(log),
      );
      expect(result).toEqual(ALLOW);
      expect(result.reason).not.toContain(PROTECTED_CONFIG_REASON);
      expect(log).toContain("collect");
      expect(log).toContain("review review");
    });

    test("disabling the escalation still keeps the static-analysis gate", async () => {
      const result = await evaluateReview(
        edit,
        { ...DEFAULT_CONFIG, protectedConfigEscalation: false },
        loggedPorts([], {
          envelope: {
            parsedCommand: {
              ...parseCommand("printf safe"),
              analysisTruncated: true,
            },
          },
        }),
      );
      expect(result).toMatchObject({
        kind: "escalate",
        decisionSource: "deterministic-policy",
      });
      expect(result.reason).not.toContain(PROTECTED_CONFIG_REASON);
    });

    test("the read tool's request to leave the project is reviewed as usual", async () => {
      const external = request({
        permission: "external_directory",
        patterns: [`${configPath}/../*`],
        metadata: { filepath: configPath },
        always: [],
      });
      const evaluate = (requestingTool?: string): Promise<{ kind: string }> =>
        evaluateReview(
          external,
          DEFAULT_CONFIG,
          loggedPorts([], {
            ...(requestingTool !== undefined && {
              envelope: { requestingTool },
            }),
          }),
        );
      expect(await evaluate("read")).toEqual(ALLOW);
      expect(await evaluate("edit")).toMatchObject({ kind: "escalate" });
      expect(await evaluate()).toMatchObject({ kind: "escalate" });
    });

    test("a read of it is reviewed as usual", async () => {
      const log: string[] = [];
      const result = await evaluateReview(
        request({
          permission: "read",
          patterns: [configPath],
          metadata: { filepath: configPath },
          always: [],
        }),
        DEFAULT_CONFIG,
        loggedPorts(log),
      );
      expect(result).toEqual(ALLOW);
      expect(log).toContain("collect");
    });
  });

  describe("a model that cannot review", () => {
    const TOO_SMALL =
      "This model's context window (8,000 tokens) is too small for a review.";

    test("a refusal asks and calls no model", async () => {
      const log: string[] = [];
      const result = await evaluateReview(
        request(),
        DEFAULT_CONFIG,
        loggedPorts(log, { refusal: TOO_SMALL }),
      );
      expect(result).toEqual({
        kind: "escalate",
        reason: TOO_SMALL,
        decisionSource: "failure-safe",
        escalationDisposition: "manual",
      });
      expect(log).toEqual([
        "active 1",
        "auxiliarySession ses_main",
        "collect",
        "active 2",
        "observe review",
        "active 3",
        "refusal",
        "active 4",
      ]);
    });

    test.each([
      ["onReviewerFailure", "deny", "deny"],
      ["onInvalidDecision", "escalate", "manual"],
    ] as const)(
      "%s set to deny gives %s (disposition %s)",
      async (setting, kind, disposition) => {
        const result = await evaluateReview(
          request(),
          {
            ...DEFAULT_CONFIG,
            riskPolicy: {
              ...DEFAULT_CONFIG.riskPolicy,
              onReviewerFailure:
                setting === "onReviewerFailure" ? "deny" : "manual",
              onInvalidDecision:
                setting === "onInvalidDecision" ? "deny" : "manual",
            },
          },
          loggedPorts([], { refusal: TOO_SMALL }),
        );
        expect(result).toMatchObject({
          kind,
          reason: TOO_SMALL,
          decisionSource: "failure-safe",
          escalationDisposition: disposition,
        });
      },
    );

    test.each(["deny", "manual"] as const)(
      "a policy %s route does not ask for a refusal",
      async (effect) => {
        const log: string[] = [];
        const result = await evaluateReview(
          request(),
          enforcing(effect),
          loggedPorts(log, { refusal: TOO_SMALL }),
        );
        expect(result.reason).toContain(`Declarative policy route: ${effect}.`);
        expect(log).not.toContain("refusal");
      },
    );
  });

  test.each([
    [true, "present", true],
    [false, "present", false],
    [true, "missing", false],
    [true, "blocked", false],
  ] as const)(
    "a redirected file, executesStdin %p and %s: script guidance %p",
    async (executesStdin, status, expected) => {
      const command = "ssh host.invalid bash < b";
      const pending = request({ metadata: { command }, patterns: [command] });
      const result = await evaluateReview(
        pending,
        DEFAULT_CONFIG,
        loggedPorts([], {
          envelope: {
            sshAudit: [
              {
                destination: "host.invalid",
                executesStdin,
                redirectedFiles: [{ path: "/w/b", status }],
              },
            ],
          },
          review: { kind: "escalate", reason: "needs a look" },
        }),
      );
      expect(result.reason.includes("stage its exact bytes locally")).toBe(
        expected,
      );
    },
  );

  test("an allow is never given the script guidance", async () => {
    const pending = request({
      metadata: { command: "ssh host.invalid 'bash -s'" },
      patterns: ["ssh host.invalid 'bash -s'"],
    });
    const result = await evaluateReview(
      pending,
      DEFAULT_CONFIG,
      loggedPorts([], {
        envelope: {
          sshAudit: [
            {
              destination: "host.invalid",
              stdinStatus: "truncated",
            },
          ],
        },
      }),
    );
    expect(result).toEqual(ALLOW);
  });
});
