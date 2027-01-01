import { expect, test } from "bun:test";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import { DEFAULT_RISK_POLICY } from "../src/modules/config/models/config-risk-policy.ts";
import { resolveConfig } from "../src/modules/config/services/config.ts";
import { HANDOFF_BUDGET_FLOOR_MS } from "../src/modules/config/services/system-one-routing.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import type { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import { SystemOneReviewerBackend } from "../src/modules/reviewer/services/backend.ts";
import { config, decision } from "./helpers.ts";
import {
  choice,
  JEV_MODEL,
  REASONING_DENY,
  REASONING_MODEL,
  response,
  routingConfig,
} from "./system-one/system-one-fixtures.ts";
import {
  answer,
  cleanUpV2ReviewFixtures,
  returns,
  type V2ReviewFixture,
  v2ReviewFixture,
} from "./v2-review-fixture.ts";
import {
  type FixtureOptions,
  type Input,
  lifecycle,
  type ServerFixture,
} from "./v2-server-fixture.ts";

const { start } = lifecycle();
cleanUpV2ReviewFixtures();

const AUTOMATION = "msg_aut_0197a1b2c3d4AbCdEfGhIjKlMn_1";
const ORDINARY = "msg_0197a1b2c3d4AbCdEfGhIjKlMn";
const SENTENCE =
  "Denied because nobody can answer in the run of a code automation.";
const TIMEOUT_REASON =
  "reviewer session call failed (Error): Reviewer timed out after 50 ms (timeoutMs; the maximum is 600000)";
const DENY_REASON: string = decision("deny").rationale;
const SHORT_BUDGET: number = HANDOFF_BUDGET_FLOOR_MS - 1;

const never = (): Promise<never> => new Promise<never>(() => {});
const lost = (): Promise<never> => Promise.reject(new Error("lost"));

function fixtureConfig(
  overrides: Partial<ReviewerConfig> = {},
): ReviewerConfig {
  return config({
    model: "fixture/reviewer",
    variant: "max",
    reviewBudgetMs: 60_000,
    ...overrides,
  });
}

function reviewed(
  shared: ReviewerConfig,
  setup: (run: V2ReviewFixture) => void = () => {},
): FixtureOptions {
  const run = v2ReviewFixture(shared, undefined, { inProcess: true });
  setup(run);
  return {
    config: shared,
    review: (
      _evidence: ReviewEnvelope,
      attempt: ReviewAttempt,
    ): Promise<ReviewExecutionResult> =>
      run.review(attempt, { config: shared }),
  };
}

const failedReply = (): unknown[] => [
  { type: "user", id: "inbox_review", text: "evidence" },
  {
    type: "assistant",
    id: "reply",
    content: [],
    finish: "error",
    error: {
      type: "provider.transport",
      message: "ECONNREFUSED: Unable to connect.",
    },
  },
];

function timeoutOptions(
  overrides: Partial<ReviewerConfig> = {},
): FixtureOptions {
  return reviewed(fixtureConfig({ timeoutMs: 50, ...overrides }), (run) => {
    run.stubs["session.wait"] = never;
  });
}

function systemOneFailure(
  shared: ReviewerConfig,
  budget?: number,
): FixtureOptions {
  const hasSecondReviewer = shared.escalationReviewer !== undefined;
  const backend = new SystemOneReviewerBackend(
    shared,
    hasSecondReviewer
      ? async (): Promise<ReviewExecutionResult> => REASONING_DENY
      : undefined,
    hasSecondReviewer ? REASONING_MODEL : undefined,
    async (): Promise<never> => {
      throw new Error("synthetic System One outage");
    },
  );
  return {
    config: shared,
    ...(budget === undefined ? {} : { budget }),
    review: (
      evidence: ReviewEnvelope,
      attempt: ReviewAttempt,
    ): Promise<ReviewExecutionResult> => backend.review(evidence, attempt),
  };
}

function systemOneUnavailableBudget(): FixtureOptions {
  const shared = routingConfig("reasoning-first");
  const backend = new SystemOneReviewerBackend(
    shared,
    async (): Promise<ReviewExecutionResult> => REASONING_DENY,
    REASONING_MODEL,
    async (): Promise<unknown> =>
      response({
        outcome: choice("escalate", ["allow", "deny", "escalate"]),
      }),
  );
  return {
    config: shared,
    budget: SHORT_BUDGET,
    review: (
      evidence: ReviewEnvelope,
      attempt: ReviewAttempt,
    ): Promise<ReviewExecutionResult> => backend.review(evidence, attempt),
  };
}

type Mode = "run" | "ordinary";
type Effect = "allow" | "deny" | "ask";

interface Row {
  name: string;
  make: () => FixtureOptions;
  effects: Record<Mode, Effect>;
  reason?: string;
  pattern?: boolean;
  added?: boolean;
}

const ROWS: Row[] = [
  {
    name: "a timed-out review",
    make: () => timeoutOptions(),
    effects: { run: "deny", ordinary: "ask" },
    reason: TIMEOUT_REASON,
    added: true,
  },
  {
    name: "a provider error on the reviewer's turn",
    make: () =>
      reviewed(fixtureConfig(), (run) => {
        run.stubs["session.prompt"] = returns({ id: "inbox_review" });
        run.stubs["session.context"] = returns(failedReply());
      }),
    effects: { run: "deny", ordinary: "ask" },
    reason:
      "reviewer session call failed (Error): The reviewer's model could not answer: ECONNREFUSED: Unable to connect.",
    added: true,
  },
  {
    name: "an allow whose cleanup is unconfirmed",
    make: () =>
      reviewed(fixtureConfig(), (run) => {
        Object.assign(run.stubs, {
          "session.interrupt": lost,
          "session.remove": lost,
          "session.get": lost,
        });
      }),
    effects: { run: "deny", ordinary: "ask" },
    reason:
      "reviewer session call failed (Error): Reviewer cleanup could not be confirmed; isolation guards remain active",
    added: true,
  },
  {
    name: "an unreadable answer on every try",
    make: () =>
      reviewed(fixtureConfig(), (run) => {
        run.stubs["session.prompt"] = returns({ id: "inbox_review" });
        run.stubs["session.context"] = returns(answer());
      }),
    effects: { run: "deny", ordinary: "ask" },
    reason: "Reviewer returned missing, invalid, or ambiguous output.",
    added: true,
  },
  {
    name: "a failed host connection",
    make: () => ({ connectionError: true }),
    effects: { run: "deny", ordinary: "ask" },
    reason:
      "permission review hook failed (Error): Connection identity mismatch",
    added: true,
  },
  {
    name: "no model may review",
    make: () => ({
      config: {
        configDegraded: ["global config model is invalid and was ignored"],
      },
    }),
    effects: { run: "deny", ordinary: "ask" },
    reason:
      'No model reviewed this request: global config model is invalid and was ignored. Set model to "session" or a provider/model ID in the trusted config, or remove the setting; restart OpenCode if approval stays off after the fix.',
    added: true,
  },
  {
    name: "a System One failure with no second reviewer",
    make: () => systemOneFailure(resolveConfig({ model: JEV_MODEL })),
    effects: { run: "deny", ordinary: "ask" },
    reason: "System One reviewer failed (Error): synthetic System One outage",
    added: true,
  },
  {
    name: "a System One failure with no budget for the second reviewer",
    make: () => systemOneFailure(routingConfig("standard"), SHORT_BUDGET),
    effects: { run: "deny", ordinary: "ask" },
    reason:
      "No review time left for the reasoning reviewer after System One failed: 14s of the review budget remain and a hand-off needs 15s. System One reviewer failed (Error): synthetic System One outage",
    pattern: true,
    added: true,
  },
  {
    name: "a reviewer escalation",
    make: () => ({
      result: {
        kind: "escalate",
        reason: "Reviewer wants a person to decide.",
        decision: decision("escalate"),
        decisionSource: "llm-reviewer",
      },
    }),
    effects: { run: "ask", ordinary: "ask" },
    reason: "Reviewer wants a person to decide.",
  },
  {
    name: "an enforced manual policy route",
    make: () => ({
      config: {
        enforcementMode: "enforce",
        policyRules: [
          {
            id: "manual-route",
            source: "global",
            effect: "manual",
            reason: "manual rule",
            when: { always: true },
          },
        ],
      },
    }),
    effects: { run: "ask", ordinary: "ask" },
    reason: "Declarative policy route: manual. manual rule",
  },
  {
    name: "an allow stopped by a gate",
    make: () => ({ config: { configDegraded: ["test degradation"] } }),
    effects: { run: "ask", ordinary: "ask" },
    reason:
      "Automatic approval is disabled: the reviewer configuration is degraded (test degradation). Fix the trusted config to restore auto-approval; restart OpenCode if approval stays off after the fix.",
  },
  {
    name: "a System One judgement with no budget for the second reviewer",
    make: () => systemOneUnavailableBudget(),
    effects: { run: "ask", ordinary: "ask" },
    reason:
      "No review time left for the reasoning reviewer after System One escalated: 14s of the review budget remain and a hand-off needs 15s. System One explicitly requested a reasoning or human review.",
    pattern: true,
  },
  {
    name: "a plain allow",
    make: () => ({}),
    effects: { run: "allow", ordinary: "allow" },
  },
  {
    name: "a plain denial",
    make: () => ({
      result: {
        kind: "deny",
        reason: DENY_REASON,
        decision: decision("deny"),
        decisionSource: "llm-reviewer",
      },
    }),
    effects: { run: "deny", ordinary: "deny" },
    reason: DENY_REASON,
  },
];

const MODES: readonly { mode: Mode; messageID: string }[] = [
  { mode: "run", messageID: AUTOMATION },
  { mode: "ordinary", messageID: ORDINARY },
];

const CASES = ROWS.flatMap((row) =>
  MODES.map(({ mode, messageID }) => ({
    name: row.name,
    make: row.make,
    reason: row.reason,
    pattern: row.pattern,
    added: row.added,
    mode,
    messageID,
    effect: row.effects[mode],
  })),
);

function callOf(harness: ServerFixture, messageID: string): Input {
  return {
    ...harness.input(),
    source: { type: "tool", messageID, id: "call_1" },
  };
}

const escapeRegExp = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

test.each(CASES)(
  "$name: $mode request leaves effect $effect",
  async ({ make, reason, pattern, added, mode, messageID, effect }) => {
    const harness = await start(make());
    const input = callOf(harness, messageID);
    await harness.evaluate(input);
    expect(input.effect).toBe(effect);
    const expectedReason =
      reason === undefined
        ? undefined
        : `${reason}${added === true && mode === "run" ? ` ${SENTENCE}` : ""}`;
    if (expectedReason === undefined) expect(input.message).toBeUndefined();
    else if (pattern === true)
      expect(input.message).toMatch(
        new RegExp(`^${escapeRegExp(expectedReason).replace("14s", "\\d+s")}$`),
      );
    else expect(input.message).toBe(expectedReason);
  },
);

test("the request that creates an automation is asked about after a timeout", async () => {
  const harness = await start(timeoutOptions());
  const base = callOf(harness, ORDINARY);
  const input: Input = {
    ...base,
    metadata: { ...base.metadata, unattended: true },
  };
  await harness.evaluate(input);
  expect(input.effect).toBe("ask");
  expect(input.message).toBe(TIMEOUT_REASON);
});

test("the audit record of a timed-out automation review is a failure-safe denial", async () => {
  const harness = await start(timeoutOptions());
  await harness.evaluate(callOf(harness, AUTOMATION));
  await harness.dispose();
  const [record] = await harness.records();
  expect(record).toMatchObject({
    outcome: "deny",
    escalationDisposition: "deny",
    decisionSource: "failure-safe",
    reason: `${TIMEOUT_REASON} ${SENTENCE}`,
  });
});

test.each(MODES)(
  "with onReviewerFailure deny, a timed-out $mode review is denied without the added sentence",
  async ({ messageID }) => {
    const harness = await start(
      timeoutOptions({
        riskPolicy: { ...DEFAULT_RISK_POLICY, onReviewerFailure: "deny" },
      }),
    );
    const input = callOf(harness, messageID);
    await harness.evaluate(input);
    expect(input.effect).toBe("deny");
    expect(input.message).toBe(TIMEOUT_REASON);
  },
);
