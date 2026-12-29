import { describe, expect, test } from "bun:test";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import type { MessageWithParts } from "../src/modules/context/models/message.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import {
  evidenceBudget,
  evidenceSections,
  transcriptChars,
} from "../src/modules/context/services/evidence-layout.ts";
import { pendingPermissionSection } from "../src/modules/context/services/pending-permission.ts";
import {
  buildEvidenceResult,
  buildTranscript,
} from "../src/modules/context/services/prompt/context.ts";
import { buildReviewerPrompt } from "../src/modules/context/services/prompt/policy.ts";
import {
  elideMiddle,
  stableJson,
  truncate,
} from "../src/modules/context/services/prompt-budget.ts";
import { redactSecrets } from "../src/utils/redact.ts";
import { request } from "./helpers.ts";

const POLICY = "Tenant policy for the prompt-size test.";
const ENVELOPE_BASE = {
  directory: "/repo",
  worktree: "/repo",
  intentHistory: "",
  enrichment: "",
  sshAudit: [],
};

function randomSource(seed: number): () => number {
  let state = seed;
  return (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function randomText(rng: () => number, length: number): string {
  const alphabet = [
    "a",
    "b",
    "c",
    "x",
    " ",
    '"',
    "\\",
    "\n",
    "\t",
    "\u0001",
    ";",
    "&",
  ];
  let text = "";
  for (let index = 0; index < length; index++) {
    const pick = alphabet[Math.floor(rng() * alphabet.length)];
    if (pick === undefined) throw new Error("missing alphabet character");
    text += pick;
  }
  return text;
}

function oldSectionText(req: PermissionRequest, cfg: ReviewerConfig): string {
  const metadata = req.metadata;
  const command = metadata.command;
  let shown = metadata;
  if (typeof command === "string") {
    const compact: Record<string, unknown> = { ...metadata };
    const input = metadata.toolInput;
    if (
      typeof input === "object" &&
      input !== null &&
      !Array.isArray(input) &&
      ((input as Record<string, unknown>).command === command ||
        (input as Record<string, unknown>).code === command)
    ) {
      const rest = { ...(input as Record<string, unknown>) };
      if (rest.command === command) delete rest.command;
      if (rest.code === command) delete rest.code;
      compact.toolInput = rest;
    }
    shown = { ...compact, command: elideMiddle(command, cfg.maxPartChars) };
  }
  const section = {
    permission: req.permission,
    patterns: req.patterns.map((pattern) =>
      typeof command === "string" && pattern === command
        ? "<same as metadata.command>"
        : pattern,
    ),
    metadata: shown,
    tool: req.tool,
  };
  return stableJson(section, cfg.maxPartChars * 2);
}

function randomMessages(rng: () => number, full: boolean): MessageWithParts[] {
  const count = full ? 6 : Math.floor(rng() * 6);
  const messages: MessageWithParts[] = [];
  for (let index = 0; index < count; index++) {
    const length = full
      ? 6_500 + Math.floor(rng() * 1_500)
      : ([0, 200, 1_000, 5_000, 8_000][Math.floor(rng() * 5)] ?? 0);
    const text = length === 0 ? "" : randomText(rng, length);
    messages.push({
      info: { id: `m${index}`, role: index % 2 === 0 ? "assistant" : "user" },
      parts: [{ type: "text", text }],
    });
  }
  return messages;
}

function randomRequest(rng: () => number): PermissionRequest {
  const length = 1 + Math.floor(rng() * 17_000);
  const command = randomText(rng, length);
  const partCount = Math.floor(rng() * 41);
  const parts: string[] = [];
  for (let index = 0; index < partCount; index++) {
    if (index === 0 && rng() < 0.1) {
      parts.push(command);
    } else if (rng() < 0.6) {
      const start = Math.floor(rng() * command.length);
      const span =
        1 + Math.floor(rng() * Math.min(200, command.length - start));
      parts.push(command.slice(start, start + span));
    } else {
      parts.push(`ZZZ_NOT_THERE_${index}`);
    }
  }
  return request({
    permission: rng() < 0.8 ? "bash" : "edit",
    metadata: { command },
    patterns: parts,
  });
}

function envelopeFor(
  req: PermissionRequest,
  transcript: string,
): ReviewEnvelope {
  return { ...ENVELOPE_BASE, request: req, transcript };
}

function oldPromptOf(
  req: PermissionRequest,
  messages: MessageWithParts[],
  cfg: ReviewerConfig,
): string | undefined {
  const oldTranscript = buildTranscript(messages, cfg);
  if (oldTranscript.length !== cfg.maxContextChars) return;
  const oldEnvelope = envelopeFor(req, oldTranscript);
  const oldText = oldSectionText(req, cfg);
  const oldEvidence = truncate(
    evidenceSections(oldEnvelope, cfg, oldText, undefined).join("\n\n"),
    evidenceBudget(oldEnvelope, cfg, 0),
  );
  return buildReviewerPrompt(
    POLICY,
    oldEvidence,
    "json_schema",
    redactSecrets(oldText),
  );
}

describe("the evidence budget follows the pending section and the transcript", () => {
  test.each([
    // [growth of the section, change of the budget]
    [0, 0],
    [1_000, -1_000],
    [14_000, -14_000],
    // The transcript stops paying at 4,000 characters.
    [20_000, -8_000],
    [30_000, 2_000],
  ])("a section longer by %d changes it by %d", (growth, change) => {
    const envelope = envelopeFor(request(), "");
    expect(
      evidenceBudget(envelope, DEFAULT_CONFIG, growth) -
        evidenceBudget(envelope, DEFAULT_CONFIG),
    ).toBe(change);
  });
});

describe("the prompt stays inside its bounds under default settings", () => {
  test("300 random cases never exceed the previous maximum and a full transcript loses no room", () => {
    const rng = randomSource(20261230);
    const cfg = DEFAULT_CONFIG;
    const baseline = buildEvidenceResult(
      envelopeFor(request({ metadata: { command: "printf safe" } }), ""),
      cfg,
    );
    const baselinePrompt = buildReviewerPrompt(
      POLICY,
      baseline.text,
      "json_schema",
      baseline.pendingAction,
    );
    const unchanged = baselinePrompt.length - 2 * baseline.pendingAction.length;
    const bound = cfg.maxContextChars + 2 * 16_000 + unchanged;
    expect(transcriptChars(cfg, 0)).toBe(cfg.maxContextChars);
    expect(transcriptChars({ ...cfg, maxContextChars: -15_900 }, 0)).toBe(
      -15_900,
    );

    let grew = 0;
    let comparedFull = 0;
    for (let index = 0; index < 300; index++) {
      const req = randomRequest(rng);
      const full = index % 2 === 0;
      const messages = randomMessages(rng, full);
      const section = pendingPermissionSection(req, cfg);
      const transcript = buildTranscript(messages, cfg, { request: req });
      const evidence = buildEvidenceResult(envelopeFor(req, transcript), cfg);
      const prompt = buildReviewerPrompt(
        POLICY,
        evidence.text,
        "json_schema",
        evidence.pendingAction,
      );
      expect(prompt.length).toBeLessThanOrEqual(bound);

      if (full && section.growth > 0) grew++;
      const oldPrompt =
        full && section.growth > 0
          ? oldPromptOf(req, messages, cfg)
          : undefined;
      if (
        oldPrompt !== undefined &&
        cfg.maxContextChars - 2 * section.growth >= 4_000
      ) {
        comparedFull++;
        expect(prompt.length).toBeLessThanOrEqual(oldPrompt.length);
      }
    }
    expect(grew).toBeGreaterThan(0);
    expect(comparedFull).toBeGreaterThan(0);
  });
});
