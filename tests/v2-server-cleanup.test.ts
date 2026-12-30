import { afterEach, expect, spyOn, test } from "bun:test";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import { DEFAULT_RISK_POLICY } from "../src/modules/config/models/config-risk-policy.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import type { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import { config, decision } from "./helpers.ts";
import {
  cleanUpV2ReviewFixtures,
  returns,
  type StubInput,
  type V2ReviewFixture,
  v2ReviewFixture,
} from "./v2-review-fixture.ts";
import { lifecycle } from "./v2-server-fixture.ts";

const { start } = lifecycle();
cleanUpV2ReviewFixtures();

const never = (): Promise<never> => new Promise<never>(() => {});
const lost = (): Promise<never> => Promise.reject(new Error("lost"));
const denial = decision("deny");

function stallsCleanup(run: V2ReviewFixture): void {
  run.stubs["session.interrupt"] = never;
  run.stubs["session.remove"] = never;
  run.stubs["session.get"] = never;
}

function rejectsCleanup(run: V2ReviewFixture): void {
  run.stubs["session.interrupt"] = lost;
  run.stubs["session.remove"] = lost;
  run.stubs["session.get"] = lost;
}

function capturesDenial(run: V2ReviewFixture): void {
  run.stubs["session.prompt"] = async (input: StubInput): Promise<unknown> => {
    await run.host.tool.execute(denial, { sessionID: `${input.sessionID}` });
    return { id: "inbox_review" };
  };
}

type Mode = "deny" | "manual";
type Effect = "deny" | "ask";
interface Row {
  name: string;
  stalled?: boolean;
  setup: (run: V2ReviewFixture) => void;
  effects: Record<Mode, Effect>;
  reason?: string;
}

const ROWS: Row[] = [
  {
    name: "a finished denial whose session survives removal",
    setup: (run: V2ReviewFixture) => {
      capturesDenial(run);
      run.stubs["session.remove"] = never;
      run.stubs["session.get"] = returns({});
    },
    effects: { deny: "deny", manual: "deny" },
    reason: denial.rationale,
  },
  {
    name: "a captured denial whose wait and cleanup never answer",
    stalled: true,
    setup: (run: V2ReviewFixture) => {
      capturesDenial(run);
      run.stubs["session.wait"] = never;
      stallsCleanup(run);
    },
    effects: { deny: "deny", manual: "deny" },
    reason: denial.rationale,
  },
  {
    name: "a finished allow when no cleanup call answers",
    setup: stallsCleanup,
    effects: { deny: "deny", manual: "ask" },
  },
  {
    name: "a wait that never answers when no cleanup call answers",
    stalled: true,
    setup: (run: V2ReviewFixture) => {
      run.stubs["session.wait"] = never;
      stallsCleanup(run);
    },
    effects: { deny: "deny", manual: "ask" },
  },
  {
    name: "a finished denial when every cleanup call rejects",
    setup: (run: V2ReviewFixture) => {
      capturesDenial(run);
      rejectsCleanup(run);
    },
    effects: { deny: "deny", manual: "deny" },
    reason: denial.rationale,
  },
  {
    name: "a finished allow when every cleanup call rejects",
    setup: rejectsCleanup,
    effects: { deny: "deny", manual: "ask" },
  },
];

let timeouts: ReturnType<typeof spyOn> | undefined;
afterEach(() => {
  timeouts?.mockRestore();
  timeouts = undefined;
});

const shortenTimeouts = (): void => {
  const actual = AbortSignal.timeout;
  timeouts = spyOn(AbortSignal, "timeout").mockImplementation((ms: number) =>
    actual(ms === 2000 ? 20 : ms),
  );
};

const reviewerConfig = (mode: Mode, stalled: boolean): ReviewerConfig =>
  config({
    model: "fixture/reviewer",
    variant: "max",
    ...(stalled ? { timeoutMs: 50 } : {}),
    reviewBudgetMs: 60_000,
    riskPolicy: { ...DEFAULT_RISK_POLICY, onReviewerFailure: mode },
  });

const CASES = ROWS.flatMap((row) =>
  (["deny", "manual"] as const).map((mode) => ({
    ...row,
    mode,
    effect: row.effects[mode],
  })),
);

test.each(CASES)(
  "$name under onReviewerFailure $mode leaves effect $effect",
  async ({ setup, stalled, mode, effect, reason }) => {
    shortenTimeouts();
    const shared = reviewerConfig(mode, stalled === true);
    const run = v2ReviewFixture(shared, undefined, { inProcess: true });
    setup(run);
    const harness = await start({
      config: shared,
      review: (_evidence: ReviewEnvelope, attempt: ReviewAttempt) =>
        run.review(attempt, { config: shared }),
    });
    const input = harness.input();
    await harness.evaluate(input);
    expect(input.effect).toBe(effect);
    if (reason !== undefined) expect(input.message).toBe(reason);
  },
);
