import { afterEach, expect, spyOn, test } from "bun:test";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import {
  cleanUpV2ReviewFixtures,
  returns,
  type Stub,
  type StubInput,
  TOOL,
  type V2ReviewFixture,
  v2ReviewFixture,
} from "./v2-review-fixture.ts";

cleanUpV2ReviewFixtures();

const interrupt = "session.interrupt";
const remove = "session.remove";
const get = "session.get";
const CLEANUP: string[] = [interrupt, remove, get];
const CLEANUP_ERROR =
  "Reviewer cleanup could not be confirmed; isolation guards remain active";

const notFound = (): Promise<never> =>
  Promise.reject({ _tag: "SessionNotFoundError" });
const lost = (): Promise<never> => Promise.reject(new Error("lost"));
const sequence = (...stubs: Stub[]): Stub => {
  const queue = [...stubs];
  return (input: StubInput): Promise<unknown> => (queue.shift() as Stub)(input);
};

const cleanupCalls = (run: V2ReviewFixture): string[] =>
  run.calls.map(([name]) => name).filter((name) => CLEANUP.includes(name));

const reviewSessionID = (run: V2ReviewFixture): string =>
  (
    run.calls.find(([name]) => name === "session.create") as [
      string,
      { id: string },
    ]
  )[1].id;

const expectReviewerFailure = (
  run: V2ReviewFixture,
  result: ReviewExecutionResult,
): void => {
  expect(result).toMatchObject({
    kind: "escalate",
    decisionSource: "failure-safe",
  });
  expect(result.reason).toContain(CLEANUP_ERROR);
  expect(result.reviewSessionID).toBe(reviewSessionID(run));
  expect(run.backend.owns(reviewSessionID(run))).toBe(true);
};

test.each([
  {
    name: "an interrupt that finds no session",
    stubs: { "session.interrupt": notFound },
    calls: [interrupt],
  },
  {
    name: "a failed interrupt",
    stubs: { "session.interrupt": lost },
    calls: [interrupt, remove, get],
  },
  {
    name: "a failed removal",
    stubs: { "session.remove": lost },
    calls: [interrupt, remove, get],
  },
  {
    name: "a session still found on the first check",
    stubs: { "session.get": sequence(returns({}), notFound) },
    calls: [interrupt, remove, get, interrupt, remove, get],
  },
  {
    name: "a session reported gone by the in-process adapter",
    stubs: {
      "session.get": () => Promise.reject({ _tag: "Session.NotFoundError" }),
    },
    calls: [interrupt, remove, get],
  },
])("$name still confirms cleanup", async ({ stubs, calls }) => {
  const run = v2ReviewFixture();
  Object.assign(run.stubs, stubs);
  expect((await run.review()).kind).toBe("allow");
  expect(cleanupCalls(run)).toEqual([...calls]);
  expect(run.backend.owns(reviewSessionID(run))).toBe(false);
});

test("a retained review session is only interrupted", async () => {
  const run = v2ReviewFixture({ retainReviewSessions: true });
  expect((await run.review()).kind).toBe("allow");
  expect(cleanupCalls(run)).toEqual([interrupt]);
});

test.each([
  {
    name: "a session that survives removal",
    stubs: { "session.get": returns({}) },
    config: {},
    calls: [interrupt, remove, get, interrupt, remove, get],
  },
  {
    name: "a failed session lookup",
    stubs: { "session.get": lost },
    config: {},
    calls: [interrupt, remove, get, interrupt, remove, get],
  },
  {
    name: "a busy session never reported gone",
    stubs: {
      "session.get": () => Promise.reject({ _tag: "Session.BusyError" }),
    },
    config: {},
    calls: [interrupt, remove, get, interrupt, remove, get],
  },
  {
    name: "a retained session that cannot be interrupted",
    stubs: { "session.interrupt": lost },
    config: { retainReviewSessions: true },
    calls: [interrupt, interrupt],
  },
])("$name returns a reviewer failure and keeps its guards", async (row) => {
  const run = v2ReviewFixture(row.config as Partial<ReviewerConfig>);
  Object.assign(run.stubs, row.stubs);
  const result = await run.review();
  expectReviewerFailure(run, result);
  expect(cleanupCalls(run)).toEqual([...row.calls]);
  const sessionID = reviewSessionID(run);
  expect(() => run.host.toolHook({ sessionID, tool: TOOL })).toThrow(
    "Operational tools are disabled in reviewer sessions",
  );
});

test("a review that fails before creating its session runs no cleanup", async () => {
  const run = v2ReviewFixture();
  run.stubs["model.list"] = returns({ data: [] });
  expect((await run.review()).kind).toBe("escalate");
  expect(cleanupCalls(run)).toEqual([]);
});

test("a failed prompt still cleans up its session", async () => {
  const run = v2ReviewFixture();
  run.stubs["session.prompt"] = lost;
  const result = await run.review();
  expect(result.reason).toBe("reviewer session call failed (Error): lost");
  expect(result.reviewSessionID).toBe(reviewSessionID(run));
  expect(cleanupCalls(run)).toEqual([interrupt, remove, get]);
});

const never = (): Promise<never> => new Promise<never>(() => {});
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

const reviewBudget = (): ReviewAttempt =>
  new ReviewAttempt("generation_fixture", 60_000);

test.each([
  { name: "session interrupt", method: interrupt },
  { name: "session removal", method: remove },
])(
  "a $name that never answers does not hold back the decision",
  async ({ method }) => {
    shortenTimeouts();
    const run = v2ReviewFixture({}, undefined, { inProcess: true });
    run.stubs[method] = never;
    expect((await run.review(reviewBudget())).kind).toBe("allow");
    expect(run.backend.owns(reviewSessionID(run))).toBe(false);
  },
);

test("a host that answers no cleanup call returns a reviewer failure and keeps its guards", async () => {
  shortenTimeouts();
  const run = v2ReviewFixture({}, undefined, { inProcess: true });
  Object.assign(run.stubs, {
    [interrupt]: never,
    [remove]: never,
    [get]: never,
  });
  expectReviewerFailure(run, await run.review(reviewBudget()));
});

test("a session check that never answers returns a reviewer failure", async () => {
  shortenTimeouts();
  const run = v2ReviewFixture({}, undefined, { inProcess: true });
  run.stubs[get] = never;
  expectReviewerFailure(run, await run.review(reviewBudget()));
  expect(run.calls.filter(([name]) => name === get)).toHaveLength(2);
});
