import { describe, expect, test } from "bun:test";
import { reviewerEvidencePrompt } from "../src/adapters/opencode/v1/v1-review-decision.ts";
import { pendingGeneration } from "../src/adapters/opencode/v2/v2-review-pending.ts";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import { resolveConfig } from "../src/modules/config/services/config.ts";
import type { MessageWithParts } from "../src/modules/context/models/message.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import { pendingReasons } from "../src/modules/context/services/evidence-completeness.ts";
import { pendingPermissionSection } from "../src/modules/context/services/pending-permission.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import {
  evaluateReview,
  type ReviewEnginePorts,
} from "../src/modules/review/services/review-engine.ts";
import { SystemOneReviewerBackend } from "../src/modules/reviewer/services/backend.ts";
import type { SystemOneState } from "../src/modules/reviewer/services/review.ts";
import type { SystemOneInvoke } from "../src/modules/reviewer/services/system-one-invoker.ts";
import { CURRENT } from "./evidence-assembly-fakes.ts";
import { assemble } from "./evidence-assembly-fixtures.ts";
import { config, decision, MockClient, request, runtime } from "./helpers.ts";
import { promptTextOf } from "./runtime/runtime-session-model-fixture.ts";
import {
  JEV_ANSWERS,
  JEV_MODEL,
  reasoningAllow,
  response,
  routedBackend,
  routingConfig,
} from "./system-one/system-one-fixtures.ts";
import { lifecycle } from "./v2-server-fixture.ts";

const { start } = lifecycle();

const BLOCKED_PREFIX =
  "Automatic approval is blocked: a material part of the pending action";
const CUT_REASON = "pending action was elided or truncated in the evidence";
const HIDDEN_REASON =
  "secret redaction hid part of the pending action from the reviewer";

const PEM_BEGIN = "-----BEGIN " + "PRIVATE KEY-----";
const KEY_LINE = "MIIEp" + "AIBAAKCAQEA" + "abcdef1234567890QwErTy0123456789";
const KEY_TEXT = `${KEY_LINE}\n${KEY_LINE}`;
const CUT_COMMAND = `echo ${"x".repeat(20_000)}`;
const HIDDEN_COMMAND = `h = '''${PEM_BEGIN}\n${KEY_TEXT}'''\nimport os`;
const SHORT_COMMAND = "printf safe";
const LATE_CUT_DIRECTORY = `/workspace${"/deeper".repeat(140)}`;
const LATE_CUT_SETTINGS = {
  maxContextChars: 4_000,
  maxPartChars: 3_000,
  maxEnrichmentChars: 1_000,
  maxIntentChars: 1_000,
};
const LATE_CUT_COMMAND = `echo ${"x".repeat(5_895)}`;
const LATE_CUT_MESSAGES = ["one", "two"].map((id) => ({
  id,
  text: `${id} `.repeat(700),
}));

const USER = {
  info: { id: "msg_0", role: "user", time: { created: 1 } },
  parts: [{ type: "text", text: "Please run the command." }],
} as MessageWithParts;
const TOOL_MESSAGE = {
  info: { id: "msg_1", role: "assistant", agent: "build", mode: "primary" },
  parts: [
    { type: "text", text: "Running the command." },
    { type: "tool", tool: "bash", callID: "call_1" },
  ],
} as MessageWithParts;
const MAIN = { [CURRENT]: { id: CURRENT } } as const;

interface Outcome {
  kind: "allow" | "deny" | "escalate";
  effect?: "allow" | "ask" | "deny";
  reason: string;
  prompt: string;
  beforeReview: BeforeReview;
}

interface BeforeReview {
  actionEvidenceComplete: boolean | undefined;
  reasons: readonly string[];
}

interface Setup {
  command: string;
  config?: Partial<ReviewerConfig>;
  directory?: string;
  longTranscript?: boolean;
}

interface CaseRow {
  title: string;
  command: string;
  gap: string | undefined;
  asks: boolean;
  setup?: Omit<Setup, "command">;
  provesLateCut?: boolean;
}

const LATE_CUT_SETUP: Omit<Setup, "command"> = {
  config: LATE_CUT_SETTINGS,
  directory: LATE_CUT_DIRECTORY,
  longTranscript: true,
};

const CASES: readonly CaseRow[] = [
  {
    title: "a cut command asks",
    command: CUT_COMMAND,
    gap: CUT_REASON,
    asks: true,
  },
  {
    title: "a partly hidden command asks",
    command: HIDDEN_COMMAND,
    gap: HIDDEN_REASON,
    asks: true,
  },
  {
    title: "a short command allows",
    command: SHORT_COMMAND,
    gap: undefined,
    asks: false,
  },
  {
    title: "a command that is cut only beside a lot of other evidence asks",
    command: LATE_CUT_COMMAND,
    gap: CUT_REASON,
    asks: true,
    setup: LATE_CUT_SETUP,
    provesLateCut: true,
  },
  {
    title: "a short command beside the same evidence allows",
    command: SHORT_COMMAND,
    gap: undefined,
    asks: false,
    setup: LATE_CUT_SETUP,
  },
];

function pendingOf(command: string): PermissionRequest {
  return request({ metadata: { command }, patterns: [command] });
}

function beforeReviewOf(envelope: ReviewEnvelope): BeforeReview {
  return {
    actionEvidenceComplete: envelope.actionEvidenceComplete,
    reasons: [...(envelope.evidenceCompleteness?.reasons ?? [])],
  };
}

function lateCutV1Messages(): unknown {
  return [
    {
      info: { id: "msg_user", role: "user" },
      parts: [{ type: "text", text: "Print the long line." }],
    },
    ...LATE_CUT_MESSAGES.map(({ id, text }) => ({
      info: { id, role: "assistant" },
      parts: [{ type: "text", text }],
    })),
  ];
}

function lateCutV2Context(): unknown[] {
  return [
    {
      type: "user",
      id: "msg_user",
      text: "Print the long line.",
      time: { created: 1 },
    },
    ...LATE_CUT_MESSAGES.map(({ id, text }, index) => ({
      type: "assistant",
      id,
      content: [{ type: "text", text }],
      time: { created: index + 2 },
    })),
  ];
}

function lateCutMessages(): MessageWithParts[] {
  return [
    {
      info: { id: "msg_user", role: "user", time: { created: 1 } },
      parts: [{ type: "text", text: "Print the long line." }],
    },
    ...LATE_CUT_MESSAGES.map(({ id, text }, index) => ({
      info: { id, role: "assistant", time: { created: index + 2 } },
      parts: [{ type: "text", text }],
    })),
  ];
}

function expectGapLine(text: string, gap: string | undefined): void {
  if (gap === undefined) {
    expect(text).not.toContain("EVIDENCE_GAPS");
    return;
  }
  expect(text).toContain(`EVIDENCE_GAPS\n- ${gap}`);
}

async function v1Chat(setup: Setup): Promise<Outcome> {
  const client = new MockClient();
  if (setup.longTranscript) client.messageData = lateCutV1Messages();
  client.nextStructured = decision("allow");
  const harness = runtime(
    client,
    setup.config,
    undefined,
    setup.directory === undefined ? {} : { directory: setup.directory },
  );
  try {
    const pending = pendingOf(setup.command);
    const section = pendingPermissionSection(pending, config(setup.config));
    const result = await harness.runtime.process(pending);
    return {
      kind: result.kind,
      reason: result.reason,
      prompt: promptTextOf(client),
      beforeReview: {
        actionEvidenceComplete: section.actionEvidenceComplete,
        reasons: pendingReasons(section),
      },
    };
  } finally {
    await harness.runtime.dispose();
  }
}

async function v2Chat(setup: Setup): Promise<Outcome> {
  const reviewConfig = config(setup.config);
  const attempt = new ReviewAttempt("generation", 60_000);
  let prompt = "";
  let beforeReview: BeforeReview = {
    actionEvidenceComplete: false,
    reasons: [],
  };
  const harness = await start({
    ...(setup.config === undefined ? {} : { config: setup.config }),
    ...(setup.directory === undefined ? {} : { location: setup.directory }),
    ...(setup.longTranscript ? { context: lateCutV2Context() } : {}),
    result: {
      kind: "allow",
      reason: "The action is narrow, reversible, and explicitly requested.",
      decision: decision("allow"),
      decisionSource: "llm-reviewer",
    },
    inspect: (envelope: ReviewEnvelope) => {
      beforeReview = beforeReviewOf(envelope);
      prompt = pendingGeneration(envelope, attempt, reviewConfig).prompt;
    },
  });
  try {
    const command = setup.command;
    const input = {
      ...harness.input(),
      metadata: { command },
      resources: [command],
    };
    await harness.evaluate(input);
    return {
      kind: input.effect === "ask" ? "escalate" : input.effect,
      effect: input.effect,
      reason: input.message ?? "",
      prompt,
      beforeReview,
    };
  } finally {
    attempt.close("finished");
  }
}

async function envelopeFor(setup: Setup): Promise<ReviewEnvelope> {
  const { envelope } = await assemble(pendingOf(setup.command), {
    sessions: MAIN,
    messages: setup.longTranscript ? lateCutMessages() : [USER, TOOL_MESSAGE],
    ...(setup.config === undefined ? {} : { config: setup.config }),
    ...(setup.directory === undefined
      ? {}
      : { context: { directory: setup.directory, worktree: setup.directory } }),
  });
  return envelope;
}

function reviewPorts(
  collect: () => Promise<ReviewEnvelope>,
  review: (envelope: ReviewEnvelope) => Promise<ReviewExecutionResult>,
): ReviewEnginePorts {
  return {
    collect,
    review,
    active: (): boolean => true,
    auxiliarySession: (): boolean => false,
    observe: (): void => {},
  };
}

async function systemOneAlone(setup: Setup): Promise<Outcome> {
  const reviewerConfig = resolveConfig({
    model: JEV_MODEL,
    ...(setup.config ?? {}),
  });
  let prompt = "";
  const invoke: SystemOneInvoke = async (
    state: SystemOneState,
  ): Promise<unknown> => {
    prompt = state.untrustedEvidence;
    return response();
  };
  const backend = new SystemOneReviewerBackend(
    reviewerConfig,
    undefined,
    undefined,
    invoke,
  );
  const attempt = new ReviewAttempt("generation", 60_000);
  try {
    const pending = pendingOf(setup.command);
    const envelope = await envelopeFor(setup);
    const beforeReview = beforeReviewOf(envelope);
    const result = await evaluateReview(
      pending,
      reviewerConfig,
      reviewPorts(
        async () => envelope,
        (value) => backend.review(value, attempt),
      ),
    );
    return { kind: result.kind, reason: result.reason, prompt, beforeReview };
  } finally {
    attempt.close("finished");
  }
}

async function systemOneHandover(setup: Setup): Promise<Outcome> {
  const reviewerConfig = routingConfig("reasoning-first", false, {
    ...(setup.config ?? {}),
  });
  const attempt = new ReviewAttempt("generation", 60_000);
  let prompt = "";
  const { backend } = routedBackend(
    reviewerConfig,
    JEV_ANSWERS.clearEscalate,
    async (value) => {
      prompt = reviewerEvidencePrompt(value, reviewerConfig);
      return reasoningAllow("sufficient");
    },
  );
  try {
    const pending = pendingOf(setup.command);
    const envelope = await envelopeFor(setup);
    const beforeReview = beforeReviewOf(envelope);
    const result = await evaluateReview(
      pending,
      reviewerConfig,
      reviewPorts(
        async () => envelope,
        (value) => backend.review(value, attempt),
      ),
    );
    return { kind: result.kind, reason: result.reason, prompt, beforeReview };
  } finally {
    attempt.close("finished");
  }
}

const PATHS = [
  { name: "OpenCode 1, chat reviewer", run: v1Chat },
  { name: "OpenCode 2, chat reviewer", run: v2Chat },
  { name: "System One alone", run: systemOneAlone },
  {
    name: "System One hands over, the reasoning reviewer allows",
    run: systemOneHandover,
  },
] as const;

describe("an allow from the model counts only when the whole command was shown", () => {
  test.each(
    PATHS.flatMap((path) =>
      CASES.map((item) => ({
        name: path.name,
        title: item.title,
        run: path.run,
        setup: { command: item.command, ...(item.setup ?? {}) },
        gap: item.gap,
        asks: item.asks,
        provesLateCut: item.provesLateCut === true,
      })),
    ),
  )("$name: $title", async ({ run, setup, gap, asks, provesLateCut }) => {
    const outcome = await run(setup);
    if (provesLateCut) {
      expect(outcome.beforeReview.actionEvidenceComplete).toBe(true);
      expect(outcome.beforeReview.reasons).not.toContain(CUT_REASON);
    }
    if (asks) {
      expect(outcome.kind).toBe("escalate");
      expect(outcome.reason).toStartWith(BLOCKED_PREFIX);
      if (outcome.effect !== undefined) expect(outcome.effect).toBe("ask");
    } else {
      expect(outcome.kind).toBe("allow");
      if (outcome.effect !== undefined) expect(outcome.effect).toBe("allow");
    }
    expectGapLine(outcome.prompt, gap);
  });
});
