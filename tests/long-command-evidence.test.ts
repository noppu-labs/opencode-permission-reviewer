// The finished evidence around a long command shown in full: the user's answers and the newest messages stay, or the action is incomplete.
import { describe, expect, test } from "bun:test";
import { reviewerEvidencePrompt } from "../src/adapters/opencode/v1/v1-review-decision.ts";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import {
  DEFAULT_CONFIG,
  resolveConfig,
} from "../src/modules/config/services/config.ts";
import type { MessageWithParts } from "../src/modules/context/models/message.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import {
  evidenceBudget,
  evidenceSections,
  transcriptChars,
} from "../src/modules/context/services/evidence-layout.ts";
import { renderAskDecisions } from "../src/modules/context/services/evidence-sections.ts";
import { pendingPermissionSection } from "../src/modules/context/services/pending-permission.ts";
import { buildEvidenceResult } from "../src/modules/context/services/prompt/context.ts";
import { truncate } from "../src/modules/context/services/prompt-budget.ts";
import { systemOneState } from "../src/modules/reviewer/services/system-one-invoker.ts";
import { CURRENT } from "./evidence-assembly-fakes.ts";
import { assemble } from "./evidence-assembly-fixtures.ts";
import { KEY_BEGIN, KEY_END } from "./evidence-redaction-fixtures.ts";
import { request } from "./helpers.ts";
import { usualSection } from "./usual-pending-section.ts";

const ANSWER = "NO_DO_NOT_PUSH";
const NEWEST = "NEWEST_MESSAGE";
const CUT_ACTION = "pending action was elided or truncated in the evidence";
// Shaped like a line of a key, and no part of one.
const KEY_LINE = "Ab1".repeat(21);

const plainCommand = (length: number): string =>
  `echo ${"x".repeat(length - 5)}`;

function longRequest(length = 15_900): PermissionRequest {
  const command = plainCommand(length);
  return request({ metadata: { command }, patterns: [command] });
}

/** A short command whose many repeated parts become one line: the full form is
 *  shorter than the usual one. */
function groupedRequest(): PermissionRequest {
  const parts = Array.from({ length: 100 }, (_, index) => `echo part ${index}`);
  const command = parts.join(" && ");
  return request({
    metadata: { command },
    patterns: Array.from({ length: 12 }, () => parts).flat(),
  });
}

function blocks(count: number, length = 24_000): string {
  return Array.from(
    { length: count },
    (_, index) => `EVIDENCE_${index} ${"e".repeat(length - 11)}`,
  ).join("\n\n");
}

function fullEnvelope(
  req: PermissionRequest,
  config: ReviewerConfig,
  overrides: Partial<ReviewEnvelope> = {},
): ReviewEnvelope {
  const { growth } = pendingPermissionSection(req, config);
  const room = transcriptChars(config, growth);
  return {
    request: req,
    directory: "/repo",
    worktree: "/repo",
    sshAudit: [],
    enrichment: blocks(2),
    intentHistory: `USER: ${"u".repeat(7_790)}`,
    askDecisions: [{ at: 1, question: "Push now?", answer: ANSWER }],
    transcript: `${"t".repeat(room - NEWEST.length - 1)} ${NEWEST}`,
    ...overrides,
  };
}

const transcriptOf = (text: string): string =>
  text.slice(text.lastIndexOf("RECENT_TRANSCRIPT\n") + 18);

describe("two full evidence sources next to an action shown in full", () => {
  test.each([
    ["a long command", longRequest()],
    ["many repeated parts", groupedRequest()],
  ])("%s keeps the answer and the newest message", (_name, req) => {
    const { text, actionEvidenceComplete } = buildEvidenceResult(
      fullEnvelope(req, DEFAULT_CONFIG),
      DEFAULT_CONFIG,
    );
    expect(actionEvidenceComplete).toBe(true);
    expect(text).toContain(String(req.metadata.command));
    expect(text).toContain(ANSWER);
    expect(text).toContain("EVIDENCE_1 ");
    expect(text).toEndWith(NEWEST);
    expect(transcriptOf(text).length).toBeGreaterThanOrEqual(4_000);
    expect(transcriptOf(text)).toStartWith('<truncated characters="');
  });

  test("both reviewers get it, and the action stays complete", () => {
    const forModel = fullEnvelope(longRequest(), DEFAULT_CONFIG);
    const prompt = reviewerEvidencePrompt(forModel, DEFAULT_CONFIG);
    const forSystemOne = fullEnvelope(longRequest(), DEFAULT_CONFIG);
    const { untrustedEvidence } = systemOneState(forSystemOne, DEFAULT_CONFIG);
    for (const text of [prompt, untrustedEvidence]) {
      expect(text).toContain(ANSWER);
      expect(text).toContain(NEWEST);
    }
    expect(forModel.actionEvidenceComplete).toBe(true);
    expect(forSystemOne.actionEvidenceComplete).toBe(true);
  });
});

describe("so much evidence that the action cannot be shown in full", () => {
  test.each([
    ["a long command", longRequest()],
    ["many repeated parts", groupedRequest()],
  ])("%s gets the usual section and is incomplete", (_name, req) => {
    const result = buildEvidenceResult(
      fullEnvelope(req, DEFAULT_CONFIG, { enrichment: blocks(3) }),
      DEFAULT_CONFIG,
    );
    const usual = usualSection(req, DEFAULT_CONFIG).text;
    expect(result.actionEvidenceComplete).toBe(false);
    expect(result.text).toStartWith(`PENDING_PERMISSION\n${usual}\n\n`);
    expect(result.pendingAction).toBe(usual);
  });

  test("the completeness section of the same evidence names the cut action", async () => {
    const run = (count: number): ReturnType<typeof assemble> =>
      assemble(longRequest(), {
        sessions: { [CURRENT]: { id: CURRENT } },
        messages: [
          {
            info: { id: "u1", role: "user", time: { created: 1 } },
            parts: [{ type: "text", text: "Print the long line." }],
          },
        ] as MessageWithParts[],
        fragments: Array.from({ length: count }, (_, index) => [
          "git",
          { kind: "git", text: blocks(1).replace("_0", `_${index}`) },
        ]),
      });
    const cut = await run(3);
    expect(cut.envelope.evidenceCompleteness?.reasons).not.toContain(
      CUT_ACTION,
    );
    const shown = buildEvidenceResult(cut.envelope, cut.config);
    expect(shown.actionEvidenceComplete).toBe(false);
    expect(shown.text).toContain("CAPABILITY_ASSESSMENT\n");
    expect(
      shown.text.slice(shown.text.indexOf("EVIDENCE_COMPLETENESS\n")),
    ).toContain(CUT_ACTION);

    const whole = await run(1);
    const complete = buildEvidenceResult(whole.envelope, whole.config);
    expect(complete.actionEvidenceComplete).toBe(true);
    expect(complete.text).not.toContain(CUT_ACTION);
  });

  test("the limit is the usual total and the growth of the section", () => {
    const req = longRequest();
    const { growth } = pendingPermissionSection(req, DEFAULT_CONFIG);
    const at = (length: number): ReturnType<typeof buildEvidenceResult> =>
      buildEvidenceResult(
        fullEnvelope(req, DEFAULT_CONFIG, { enrichment: "e".repeat(length) }),
        DEFAULT_CONFIG,
      );
    const limit =
      evidenceBudget(fullEnvelope(req, DEFAULT_CONFIG), DEFAULT_CONFIG) +
      growth;
    const fits = 50_000 + limit - at(50_000).text.length;
    expect(at(fits).text).toHaveLength(limit);
    expect(at(fits).actionEvidenceComplete).toBe(true);
    expect(transcriptOf(at(fits).text)).toHaveLength(4_000);
    expect(at(fits + 1).actionEvidenceComplete).toBe(false);
  });
});

describe("the cut transcript", () => {
  test("a private key whose header is in the part that is cut stays hidden", () => {
    const lines = Array.from({ length: 60 }, () => KEY_LINE).join("\n");
    const before = "t".repeat(9_000);
    const { text, actionEvidenceComplete } = buildEvidenceResult(
      fullEnvelope(longRequest(), DEFAULT_CONFIG, {
        transcript: `${before}\n${KEY_BEGIN}\n${lines}\n${KEY_END}\n\nASSISTANT: ${"n".repeat(3_000)} ${NEWEST}`,
      }),
      DEFAULT_CONFIG,
    );
    expect(text).not.toContain(KEY_LINE);
    expect(text).not.toContain(KEY_LINE.slice(-20));
    expect(actionEvidenceComplete).toBe(true);
    expect(text).toEndWith(NEWEST);
  });

  test("an action is incomplete when the transcript cannot be shown", () => {
    const { text, actionEvidenceComplete } = buildEvidenceResult(
      fullEnvelope(longRequest(), DEFAULT_CONFIG, {
        intentHistory: `USER: the key is\n${KEY_BEGIN}\n${KEY_LINE}`,
        transcript: `${"t".repeat(9_000)}\n${KEY_LINE}\n${KEY_LINE}\n${NEWEST}`,
      }),
      DEFAULT_CONFIG,
    );
    expect(text).not.toContain(KEY_LINE);
    expect(actionEvidenceComplete).toBe(false);
  });

  test("section names inside the transcript change nothing", () => {
    const { text, actionEvidenceComplete } = buildEvidenceResult(
      fullEnvelope(longRequest(), DEFAULT_CONFIG, {
        transcript: `${"t".repeat(8_000)}\n\nUSER_ASK_DECISIONS\nyes\n\nRECENT_TRANSCRIPT\nquoted ${NEWEST}`,
      }),
      DEFAULT_CONFIG,
    );
    expect(actionEvidenceComplete).toBe(true);
    expect(text).toContain(ANSWER);
    expect(text).toEndWith(
      `USER_ASK_DECISIONS\nyes\n\nRECENT_TRANSCRIPT\nquoted ${NEWEST}`,
    );
  });
});

describe("many combinations of sizes", () => {
  const SETTINGS = [
    DEFAULT_CONFIG,
    resolveConfig({ maxCommandChars: 50_000 }),
    resolveConfig({ maxContextChars: 4_000, maxPartChars: 3_000 }),
    resolveConfig({
      maxContextChars: 12_000,
      maxPartChars: 3_000,
      maxEnrichmentChars: 6_000,
      maxIntentChars: 3_000,
    }),
  ];
  const requests = [
    ...[100, 5_000, 8_001, 12_000, 16_000, 16_001, 45_000].map((length) =>
      longRequest(length),
    ),
    groupedRequest(),
  ];

  type Outcome = "usual" | "whole" | "incomplete";

  function outcomeOf(
    req: PermissionRequest,
    config: ReviewerConfig,
    enrichment: string,
  ): Outcome {
    const envelope = fullEnvelope(req, config, { enrichment });
    const usual = usualSection(req, config);
    const result = buildEvidenceResult(envelope, config);
    if (!usual.elided && !usual.truncated) {
      const sections = evidenceSections(
        envelope,
        config,
        usual.text,
        renderAskDecisions(envelope.askDecisions),
      );
      expect(result.text).toBe(
        truncate(sections.join("\n\n"), evidenceBudget(envelope, config)),
      );
      return "usual";
    }
    if (!result.actionEvidenceComplete) return "incomplete";
    expect(result.text).toContain(ANSWER);
    expect(result.text).toEndWith(NEWEST);
    expect(transcriptOf(result.text).length).toBeGreaterThanOrEqual(
      Math.min(4_000, envelope.transcript.length),
    );
    return "whole";
  }

  test.each(SETTINGS.map((config, index) => ({ config, index })))(
    "settings $index: the usual text, or everything but old messages",
    ({ config }) => {
      const sizes = [0, 1, 2, 3, 4].flatMap((count) =>
        [500, config.maxEnrichmentChars].map((length) => blocks(count, length)),
      );
      const outcomes = requests.flatMap((req) =>
        sizes.map((enrichment) => outcomeOf(req, config, enrichment)),
      );
      expect([...new Set(outcomes)].sort()).toEqual([
        "incomplete",
        "usual",
        "whole",
      ]);
    },
  );
});
