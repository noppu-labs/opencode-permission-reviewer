import { describe, expect, test } from "bun:test";
import { reviewerEvidencePrompt } from "../src/adapters/opencode/v1/v1-review-decision.ts";
import { pendingGeneration } from "../src/adapters/opencode/v2/v2-review-pending.ts";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import { resolveConfig } from "../src/modules/config/services/config.ts";
import type { MessageWithParts } from "../src/modules/context/models/message.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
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
}

const CASES = [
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
] as const;

function pendingOf(command: string): PermissionRequest {
  return request({ metadata: { command }, patterns: [command] });
}

function expectGapLine(text: string, gap: string | undefined): void {
  if (gap === undefined) {
    expect(text).not.toContain("EVIDENCE_GAPS");
    return;
  }
  expect(text).toContain(`EVIDENCE_GAPS\n- ${gap}`);
}

async function v1Chat(command: string): Promise<Outcome> {
  const client = new MockClient();
  client.nextStructured = decision("allow");
  const harness = runtime(client);
  try {
    const result = await harness.runtime.process(pendingOf(command));
    return {
      kind: result.kind,
      reason: result.reason,
      prompt: promptTextOf(client),
    };
  } finally {
    await harness.runtime.dispose();
  }
}

async function v2Chat(command: string): Promise<Outcome> {
  const reviewConfig = config();
  const attempt = new ReviewAttempt("generation", 60_000);
  let prompt = "";
  const harness = await start({
    result: {
      kind: "allow",
      reason: "The action is narrow, reversible, and explicitly requested.",
      decision: decision("allow"),
      decisionSource: "llm-reviewer",
    },
    inspect: (envelope: ReviewEnvelope) => {
      prompt = pendingGeneration(envelope, attempt, reviewConfig).prompt;
    },
  });
  try {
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
    };
  } finally {
    attempt.close("finished");
  }
}

async function envelopeFor(command: string): Promise<ReviewEnvelope> {
  const { envelope } = await assemble(pendingOf(command), {
    sessions: MAIN,
    messages: [USER, TOOL_MESSAGE],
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

async function systemOneAlone(command: string): Promise<Outcome> {
  const reviewerConfig = resolveConfig({ model: JEV_MODEL });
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
    const pending = pendingOf(command);
    const envelope = await envelopeFor(command);
    const result = await evaluateReview(
      pending,
      reviewerConfig,
      reviewPorts(
        async () => envelope,
        (value) => backend.review(value, attempt),
      ),
    );
    return { kind: result.kind, reason: result.reason, prompt };
  } finally {
    attempt.close("finished");
  }
}

async function systemOneHandover(command: string): Promise<Outcome> {
  const reviewerConfig = routingConfig("reasoning-first");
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
    const pending = pendingOf(command);
    const envelope = await envelopeFor(command);
    const result = await evaluateReview(
      pending,
      reviewerConfig,
      reviewPorts(
        async () => envelope,
        (value) => backend.review(value, attempt),
      ),
    );
    return { kind: result.kind, reason: result.reason, prompt };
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

describe("the model says allow, the plugin still asks", () => {
  test.each(
    PATHS.flatMap((path) =>
      CASES.map((item) => ({
        name: path.name,
        title: item.title,
        run: path.run,
        command: item.command,
        gap: item.gap,
        asks: item.asks,
      })),
    ),
  )("$name: $title", async ({ run, command, gap, asks }) => {
    const outcome = await run(command);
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
