import { describe, expect, test } from "bun:test";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import {
  DEFAULT_CONFIG,
  resolveConfig,
} from "../src/modules/config/services/config.ts";
import type { MessageWithParts } from "../src/modules/context/models/message.ts";
import {
  commandChars,
  pendingPermissionSection,
} from "../src/modules/context/services/pending-permission.ts";
import {
  buildEvidenceResult,
  buildTranscript,
} from "../src/modules/context/services/prompt/context.ts";
import {
  elideMiddle,
  stableJson,
} from "../src/modules/context/services/prompt-budget.ts";
import { CURRENT } from "./evidence-assembly-fakes.ts";
import { assemble } from "./evidence-assembly-fixtures.ts";
import { request } from "./helpers.ts";

function commandOfLength(length: number, prefix = "echo "): string {
  return prefix + "x".repeat(length - prefix.length);
}

function oldSection(
  req: PermissionRequest,
  cfg: ReviewerConfig,
): { text: string; elided: boolean; truncated: boolean } {
  const metadata = req.metadata;
  const command = metadata.command;
  let shown = metadata;
  let elided = false;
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
    shown = {
      ...compact,
      command: elideMiddle(command, cfg.maxPartChars),
    };
    elided = command.length > cfg.maxPartChars;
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
  const text = stableJson(section, cfg.maxPartChars * 2);
  return {
    text,
    elided,
    truncated: text.includes('<truncated characters="'),
  };
}

function assistantMessage(id: string, text: string): MessageWithParts {
  return {
    info: { id, role: "assistant" },
    parts: [{ type: "text", text }],
  };
}

function sectionBody(evidence: string, name: string): string {
  const start = evidence.indexOf(`${name}\n`);
  const end = evidence.indexOf("\n\n", start);
  return evidence.slice(start, end < 0 ? undefined : end);
}

describe("a pending command that fits the new limits", () => {
  test("a command of 7,900 characters keeps today's exact text", () => {
    const command = commandOfLength(7_900);
    const result = pendingPermissionSection(
      request({ metadata: { command }, patterns: [command] }),
      DEFAULT_CONFIG,
    );
    expect(result.text).toBe(`{
  "permission": "bash",
  "patterns": [
    "<same as metadata.command>"
  ],
  "metadata": {
    "command": "${command}"
  },
  "tool": {
    "messageID": "msg_1",
    "callID": "call_1"
  }
}`);
    expect(result).toEqual({
      text: result.text,
      actionEvidenceComplete: true,
      elidedOrTruncated: false,
      redactionHidesAction: false,
      growth: 0,
    });
  });

  test("a command with parts whose section fits keeps today's exact text", () => {
    const command = "echo one && echo two";
    const result = pendingPermissionSection(
      request({
        metadata: { command },
        patterns: ["echo one", "echo two", command, "echo other"],
      }),
      DEFAULT_CONFIG,
    );
    expect(result.text).toBe(`{
  "permission": "bash",
  "patterns": [
    "echo one",
    "echo two",
    "<same as metadata.command>",
    "echo other"
  ],
  "metadata": {
    "command": "${command}"
  },
  "tool": {
    "messageID": "msg_1",
    "callID": "call_1"
  }
}`);
    expect(result.actionEvidenceComplete).toBe(true);
    expect(result.growth).toBe(0);
  });
});

describe("commands shown in full up to the command limit", () => {
  test.each([8_001, 12_000, 16_000])(
    "a command of %d characters stands whole and is complete",
    (length) => {
      const command = commandOfLength(length);
      const result = pendingPermissionSection(
        request({ metadata: { command }, patterns: [command] }),
        DEFAULT_CONFIG,
      );
      expect(result.text).toContain(command);
      expect(result.text).not.toContain("<elided");
      expect(result.actionEvidenceComplete).toBe(true);
      expect(result.elidedOrTruncated).toBe(false);
      expect(result.redactionHidesAction).toBe(false);
      expect(result.growth).toBeGreaterThan(0);
    },
  );

  test("a command of 16,001 characters keeps today's cut text", () => {
    const command = commandOfLength(16_001);
    const req = request({ metadata: { command }, patterns: [command] });
    const result = pendingPermissionSection(req, DEFAULT_CONFIG);
    expect(result.text).toBe(oldSection(req, DEFAULT_CONFIG).text);
    expect(result.text).toContain("<elided");
    expect(result.actionEvidenceComplete).toBe(false);
    expect(result.elidedOrTruncated).toBe(true);
    expect(result.growth).toBe(0);
  });
});

describe("parts that stand word for word in the command", () => {
  test("a 9,000 character command with 20 parts shows one line in their place", () => {
    const parts = Array.from(
      { length: 20 },
      (_, index) => `echo p${String(index).padStart(2, "0")}`,
    );
    const base = parts.join("; ");
    const command = `${base}; echo ${"x".repeat(9_000 - base.length - 7)}`;
    expect(command.length).toBe(9_000);
    const result = pendingPermissionSection(
      request({
        metadata: { command },
        patterns: [command, "echo not in command", ...parts],
      }),
      DEFAULT_CONFIG,
    );
    expect(result.actionEvidenceComplete).toBe(true);
    expect(result.text).toContain(command);
    expect(JSON.parse(result.text).patterns).toEqual([
      "<same as metadata.command>",
      "echo not in command",
      "<parts that stand word for word in metadata.command: 20>",
    ]);
    expect(
      result.text.split("<parts that stand word for word in metadata.command:"),
    ).toHaveLength(2);
  });

  test("a command still too long keeps all parts and adds no parts line", () => {
    const prefix = "echo p00; echo p01; ";
    const command = prefix + commandOfLength(16_001 - prefix.length);
    expect(command.length).toBe(16_001);
    const req = request({
      metadata: { command },
      patterns: [command, "echo p00", "echo p01", "echo not in command"],
    });
    const result = pendingPermissionSection(req, DEFAULT_CONFIG);
    expect(result.actionEvidenceComplete).toBe(false);
    expect(result.text).toBe(oldSection(req, DEFAULT_CONFIG).text);
    expect(result.text).not.toContain("<parts that stand");
    expect(JSON.parse(result.text).patterns).toEqual([
      "<same as metadata.command>",
      "echo p00",
      "echo p01",
      "echo not in command",
    ]);
  });

  test("a 3,000 character command with many parts is complete now", () => {
    const tokens = Array.from(
      { length: 100 },
      (_, index) => `echo p${String(index).padStart(3, "0")}`,
    );
    const base = tokens.join(" && ");
    const command = `${base} && ${commandOfLength(3_000 - base.length - 4)}`;
    expect(command.length).toBe(3_000);
    const patterns = Array.from({ length: 1_200 }, (_, index) => {
      const token = tokens[index % tokens.length];
      if (token === undefined) throw new Error("missing token");
      return token;
    });
    const req = request({ metadata: { command }, patterns });
    expect(oldSection(req, DEFAULT_CONFIG).truncated).toBe(true);
    const result = pendingPermissionSection(req, DEFAULT_CONFIG);
    expect(result.actionEvidenceComplete).toBe(true);
    expect(result.text).toContain(command);
    expect(JSON.parse(result.text).patterns).toEqual([
      "<parts that stand word for word in metadata.command: 1200>",
    ]);
  });

  test("a section still too long without the repeated parts keeps today's cut text", () => {
    const command = commandOfLength(3_000);
    const patterns = Array.from(
      { length: 30 },
      (_, index) => `printf ${index} ${"y".repeat(1_000)}`,
    );
    const req = request({ metadata: { command }, patterns });
    const result = pendingPermissionSection(req, DEFAULT_CONFIG);
    expect(result.actionEvidenceComplete).toBe(false);
    expect(result.elidedOrTruncated).toBe(true);
    expect(result.growth).toBe(0);
    expect(result.text).toBe(oldSection(req, DEFAULT_CONFIG).text);
  });

  test("a permission other than bash keeps all its patterns", () => {
    const command = `echo p0; ${commandOfLength(9_000 - 9)}`;
    expect(command.length).toBe(9_000);
    const result = pendingPermissionSection(
      request({
        permission: "edit",
        metadata: { command },
        patterns: [command, "echo p0", "not in command"],
      }),
      DEFAULT_CONFIG,
    );
    expect(result.actionEvidenceComplete).toBe(true);
    expect(result.text).toContain(command);
    expect(JSON.parse(result.text).patterns).toEqual([
      "<same as metadata.command>",
      "echo p0",
      "not in command",
    ]);
  });
});

describe("redaction and long commands with parts", () => {
  const VALUE = "abcdefgh" + "1234";
  const TOKEN = `TOKEN=${VALUE}`;

  test("a harmless redacted value in the command and in a part stays complete", () => {
    const command = `${TOKEN} echo start && ${commandOfLength(8_400 - TOKEN.length - 18)} && echo end`;
    const result = pendingPermissionSection(
      request({
        metadata: { command },
        patterns: [command, TOKEN],
      }),
      DEFAULT_CONFIG,
    );
    expect(result.actionEvidenceComplete).toBe(true);
    expect(result.redactionHidesAction).toBe(false);
    expect(result.text).toContain("[REDACTED:");
    expect(result.text).not.toContain(VALUE);
    expect(result.text).toContain("echo start");
    expect(result.growth).toBeGreaterThan(0);
  });

  test("a redaction that changes the command shape is not complete and equals today's text", () => {
    const command = `API_KEY=${VALUE};rm -rf ~/work\n${commandOfLength(8_400 - 26)}`;
    const req = request({ metadata: { command }, patterns: [command] });
    const result = pendingPermissionSection(req, DEFAULT_CONFIG);
    expect(result.actionEvidenceComplete).toBe(false);
    expect(result.elidedOrTruncated).toBe(true);
    expect(result.growth).toBe(0);
    expect(result.text).toBe(oldSection(req, DEFAULT_CONFIG).text);
  });

  test("a redaction that changes the shape only in a part B would replace is not complete", () => {
    const part = `API_KEY=${VALUE};rm -rf ~/work`;
    const command = `# ${part}\n${commandOfLength(8_400 - part.length - 3)}`;
    const req = request({ metadata: { command }, patterns: [part] });
    const result = pendingPermissionSection(req, DEFAULT_CONFIG);
    expect(result.actionEvidenceComplete).toBe(false);
    expect(result.elidedOrTruncated).toBe(true);
    expect(result.growth).toBe(0);
    expect(result.text).not.toContain("<parts that stand");
    expect(result.text).toBe(oldSection(req, DEFAULT_CONFIG).text);
  });
});

describe("command limits from the configuration", () => {
  test("maxPartChars 500 alone gives a limit of 1,000 and cuts 1,001", () => {
    const small = resolveConfig({ maxPartChars: 500 });
    expect(commandChars(small)).toBe(1_000);
    const command = commandOfLength(1_001);
    const result = pendingPermissionSection(
      request({ metadata: { command }, patterns: [command] }),
      small,
    );
    expect(result.actionEvidenceComplete).toBe(false);
    expect(result.text).toContain("<elided");
    const fits = commandOfLength(1_000);
    expect(
      pendingPermissionSection(
        request({ metadata: { command: fits }, patterns: [fits] }),
        small,
      ).actionEvidenceComplete,
    ).toBe(true);
  });

  test("maxPartChars 50,000 gives a limit of 50,000 and a section limit of 100,000", () => {
    const large = resolveConfig({ maxPartChars: 50_000 });
    expect(commandChars(large)).toBe(50_000);
    const command = commandOfLength(50_000);
    expect(
      pendingPermissionSection(
        request({ metadata: { command }, patterns: [command] }),
        large,
      ).actionEvidenceComplete,
    ).toBe(true);
    const tooLong = commandOfLength(50_001);
    expect(
      pendingPermissionSection(
        request({ metadata: { command: tooLong }, patterns: [tooLong] }),
        large,
      ).actionEvidenceComplete,
    ).toBe(false);

    const part = command.slice(0, 1_000);
    const withDescription = request({
      metadata: { command, description: "d".repeat(30_000) },
      patterns: [...Array.from({ length: 80 }, () => part), command],
    });
    const result = pendingPermissionSection(withDescription, large);
    expect(result.text.length).toBeGreaterThan(54_000);
    expect(result.text.length).toBeLessThanOrEqual(100_000);
    expect(result.actionEvidenceComplete).toBe(true);
  });

  test("maxCommandChars below maxPartChars counts as maxPartChars", () => {
    const limited = resolveConfig({
      maxPartChars: 8_000,
      maxCommandChars: 500,
    });
    expect(commandChars(limited)).toBe(8_000);
    const command = commandOfLength(8_001);
    const result = pendingPermissionSection(
      request({ metadata: { command }, patterns: [command] }),
      limited,
    );
    expect(result.actionEvidenceComplete).toBe(false);
    expect(result.text).toContain("<elided");
  });

  test("maxCommandChars 30,000 shows 29,000 characters", () => {
    const wide = resolveConfig({ maxCommandChars: 30_000 });
    expect(commandChars(wide)).toBe(30_000);
    const command = commandOfLength(29_000);
    const result = pendingPermissionSection(
      request({ metadata: { command }, patterns: [command] }),
      wide,
    );
    expect(result.actionEvidenceComplete).toBe(true);
    expect(result.text).toContain(command);
    expect(result.growth).toBeGreaterThan(0);
  });
});

describe("transcript room and the evidence budget", () => {
  test("an overfull transcript with a long command keeps the newest message whole", async () => {
    const command = commandOfLength(12_000);
    const newest = `NEWEST_MARKER ${"n".repeat(4_000)}`;
    const newer = Array.from(
      { length: 4 },
      (_, index) => `newer-${index} ${"q".repeat(5_000)}`,
    );
    const oldest = `OLDEST_MARKER ${"o".repeat(4_000)}`;
    const messages = [
      assistantMessage("m0", oldest),
      ...newer.map((text, index) => assistantMessage(`m${index + 1}`, text)),
      assistantMessage("m9", newest),
    ];
    const { envelope, config: cfg } = await assemble(
      request({ metadata: { command }, patterns: [command] }),
      {
        messages,
        config: { maxEnrichmentChars: 1_000, maxIntentChars: 1_000 },
        fragments: [["git", { kind: "git", text: "E".repeat(1_000) }]],
      },
    );
    const { growth } = pendingPermissionSection(envelope.request, cfg);
    expect(growth).toBeGreaterThan(0);
    expect(envelope.transcript).toHaveLength(cfg.maxContextChars - 2 * growth);
    const result = buildEvidenceResult(envelope, cfg);
    expect(result.actionEvidenceComplete).toBe(true);
    expect(result.text).toContain(newest);
    expect(result.text).not.toContain("OLDEST_MARKER");
    expect(result.text).not.toMatch(/<truncated characters="\d+" \/>\s*$/);
    expect(envelope.actionEvidenceComplete).toBe(true);
  });

  test("the user's words stay the same for short and long commands", async () => {
    const userText = "Fix the parser and keep the tests passing.";
    const messages = [
      {
        info: { id: "u1", role: "user", time: { created: 1 } },
        parts: [{ type: "text", text: userText }],
      },
    ] as MessageWithParts[];
    const scenario = {
      messages,
      intentMessages: messages,
      sessions: { [CURRENT]: { id: CURRENT } },
    };
    const shortCommand = "echo short";
    const longCommand = commandOfLength(12_000);
    const short = await assemble(
      request({
        metadata: { command: shortCommand },
        patterns: [shortCommand],
      }),
      scenario,
    );
    const long = await assemble(
      request({ metadata: { command: longCommand }, patterns: [longCommand] }),
      scenario,
    );
    const shortEvidence = buildEvidenceResult(
      short.envelope,
      short.config,
    ).text;
    const longEvidence = buildEvidenceResult(long.envelope, long.config).text;
    expect(long.envelope.actionEvidenceComplete).toBe(true);
    expect(sectionBody(longEvidence, "DIRECT_USER_INTENT")).toBe(
      sectionBody(shortEvidence, "DIRECT_USER_INTENT"),
    );
    expect(sectionBody(longEvidence, "USER_INTENT_HISTORY")).toBe(
      sectionBody(shortEvidence, "USER_INTENT_HISTORY"),
    );
    expect(sectionBody(longEvidence, "DIRECT_USER_INTENT")).toContain(userText);
  });

  test("at least 4,000 characters of transcript stay with a large maxCommandChars", () => {
    const cfg = resolveConfig({ maxCommandChars: 50_000 });
    const command = commandOfLength(50_000);
    const req = request({ metadata: { command }, patterns: [command] });
    const messages = [
      assistantMessage("m1", `${"t".repeat(7_900)} ONLY_MESSAGE`),
    ];
    const transcript = buildTranscript(messages, cfg, { request: req });
    expect(transcript.length).toBeGreaterThanOrEqual(4_000);
    expect(transcript).toContain("ONLY_MESSAGE");
  });
});
