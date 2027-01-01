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
  renderSection,
  shownPatterns,
} from "../src/modules/context/services/pending-section.ts";
import {
  buildEvidenceResult,
  buildTranscript,
} from "../src/modules/context/services/prompt/context.ts";
import { CURRENT } from "./evidence-assembly-fakes.ts";
import { assemble } from "./evidence-assembly-fixtures.ts";
import { request } from "./helpers.ts";
import { usualSection } from "./usual-pending-section.ts";

function commandOfLength(length: number, prefix = "echo "): string {
  return prefix + "x".repeat(length - prefix.length);
}

function pendingRequest(
  command: string,
  patterns: string[] = [command],
  overrides: Partial<PermissionRequest> = {},
): PermissionRequest {
  return request({ metadata: { command }, patterns, ...overrides });
}

function expectUsualCutText(
  req: PermissionRequest,
  config: ReviewerConfig = DEFAULT_CONFIG,
): void {
  const result = pendingPermissionSection(req, config);
  expect(result.text).toBe(usualSection(req, config).text);
  expect(result.text).not.toContain("<parts that stand");
  expect(result).toMatchObject({
    actionEvidenceComplete: false,
    elidedOrTruncated: true,
    growth: 0,
  });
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
  test("a command of 7,900 characters has the usual text", () => {
    const command = commandOfLength(7_900);
    const result = pendingPermissionSection(
      pendingRequest(command),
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
      wide: false,
      growth: 0,
    });
  });

  test("a command with parts whose section fits has the usual text", () => {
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
  test("a section limit of 22 characters reports a cut", () => {
    const req = pendingRequest(commandOfLength(100));
    const rendered = renderSection(req, 100, 22, shownPatterns(req, false));
    expect(rendered.truncated).toBe(true);
  });

  test.each([8_001, 12_000, 16_000])(
    "a command of %d characters stands whole and is complete",
    (length) => {
      const command = commandOfLength(length);
      const result = pendingPermissionSection(
        pendingRequest(command),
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

  test("a command of 16,001 characters has the usual cut text", () => {
    const command = commandOfLength(16_001);
    const req = pendingRequest(command);
    expectUsualCutText(req);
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
    expect(result.text).toBe(usualSection(req, DEFAULT_CONFIG).text);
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
    const req = pendingRequest(command, patterns);
    expect(usualSection(req, DEFAULT_CONFIG).truncated).toBe(true);
    const result = pendingPermissionSection(req, DEFAULT_CONFIG);
    expect(result.actionEvidenceComplete).toBe(true);
    expect(result.text).toContain(command);
    expect(JSON.parse(result.text).patterns).toEqual([
      "<parts that stand word for word in metadata.command: 1200>",
    ]);
    expect(result.text.length).toBeLessThan(
      usualSection(req, DEFAULT_CONFIG).text.length,
    );
    expect(result.growth).toBe(0);
  });

  test("a section still too long without the repeated parts has the usual cut text", () => {
    const command = commandOfLength(3_000);
    const patterns = Array.from(
      { length: 30 },
      (_, index) => `printf ${index} ${"y".repeat(1_000)}`,
    );
    const req = pendingRequest(command, patterns);
    expectUsualCutText(req);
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

  test("a redaction that changes the command shape is not complete and has the usual text", () => {
    const command = `API_KEY=${VALUE};rm -rf ~/work\n${commandOfLength(8_400 - 26)}`;
    const req = pendingRequest(command);
    expectUsualCutText(req);
  });

  test("a redaction that changes the shape only in a part that would become one line is not complete", () => {
    const part = `API_KEY=${VALUE};rm -rf ~/work`;
    const command = `# ${part}\n${commandOfLength(8_400 - part.length - 3)}`;
    const req = pendingRequest(command, [part]);
    expectUsualCutText(req);
  });
});

describe("the full form is used only where redaction leaves the command's shape unchanged", () => {
  const VALUE = "abcdefgh" + "1234";
  const hidden = `API_KEY=${VALUE};make deploy`;

  test("a part is checked even when all parts together are over the section limit", () => {
    const repeated = Array.from({ length: 1_200 }, () => "echo repeated part");
    const command = `# ${hidden}\necho repeated part\n${commandOfLength(8_400)}`;
    expectUsualCutText(pendingRequest(command, [...repeated, hidden]));
  });

  test.each(["external_directory", "edit", "mcp_run"])(
    "a long command under the permission %s is checked as well",
    (permission) => {
      const command = `${hidden}\n${commandOfLength(8_400)}`;
      expectUsualCutText(pendingRequest(command, [command], { permission }));
      const plain = `make deploy\n${commandOfLength(8_400)}`;
      expect(
        pendingPermissionSection(
          pendingRequest(plain, [plain], { permission }),
          DEFAULT_CONFIG,
        ).actionEvidenceComplete,
      ).toBe(true);
    },
  );
});

describe("command limits from the configuration", () => {
  test("maxPartChars 500 alone gives a limit of 1,000 and cuts 1,001", () => {
    const small = resolveConfig({ maxPartChars: 500 });
    expect(commandChars(small)).toBe(1_000);
    const command = commandOfLength(1_001);
    const result = pendingPermissionSection(pendingRequest(command), small);
    expect(result.actionEvidenceComplete).toBe(false);
    expect(result.text).toContain("<elided");
    const fits = commandOfLength(1_000);
    expect(
      pendingPermissionSection(pendingRequest(fits), small)
        .actionEvidenceComplete,
    ).toBe(true);
  });

  test("maxPartChars 50,000 gives a limit of 50,000 and a section limit of 100,000", () => {
    const large = resolveConfig({ maxPartChars: 50_000 });
    expect(commandChars(large)).toBe(50_000);
    const command = commandOfLength(50_000);
    expect(
      pendingPermissionSection(pendingRequest(command), large)
        .actionEvidenceComplete,
    ).toBe(true);
    const tooLong = commandOfLength(50_001);
    expect(
      pendingPermissionSection(pendingRequest(tooLong), large)
        .actionEvidenceComplete,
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
    const result = pendingPermissionSection(pendingRequest(command), limited);
    expect(result.actionEvidenceComplete).toBe(false);
    expect(result.text).toContain("<elided");
  });

  test("maxCommandChars 30,000 shows 29,000 characters", () => {
    const wide = resolveConfig({ maxCommandChars: 30_000 });
    expect(commandChars(wide)).toBe(30_000);
    const command = commandOfLength(29_000);
    const result = pendingPermissionSection(pendingRequest(command), wide);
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
    const { envelope, config: cfg } = await assemble(pendingRequest(command), {
      messages,
      config: { maxEnrichmentChars: 1_000, maxIntentChars: 1_000 },
      fragments: [["git", { kind: "git", text: "E".repeat(1_000) }]],
    });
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
    const long = await assemble(pendingRequest(longCommand), scenario);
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

  test("the budget covers a section that grew by more than the transcript gave up", () => {
    const cfg = resolveConfig({ maxCommandChars: 50_000 });
    const command = commandOfLength(49_000);
    const result = buildEvidenceResult(
      {
        request: pendingRequest(command),
        directory: "/repo",
        worktree: "/repo",
        intentHistory: `USER: ${"u".repeat(7_900)}`,
        enrichment: `EVIDENCE ${"e".repeat(23_900)}`,
        transcript: `${"t".repeat(3_900)} NEWEST_MESSAGE`,
        sshAudit: [],
      },
      cfg,
    );
    expect(result.actionEvidenceComplete).toBe(true);
    expect(result.text).toEndWith("NEWEST_MESSAGE");
  });

  test("at least 4,000 characters of transcript stay with a large maxCommandChars", () => {
    const cfg = resolveConfig({ maxCommandChars: 50_000 });
    const command = commandOfLength(50_000);
    const req = pendingRequest(command);
    const messages = [
      assistantMessage("m1", `${"t".repeat(7_900)} ONLY_MESSAGE`),
    ];
    const transcript = buildTranscript(messages, cfg, { request: req });
    expect(transcript.length).toBeGreaterThanOrEqual(4_000);
    expect(transcript).toContain("ONLY_MESSAGE");
  });
});
