import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type { ActorProfile } from "../src/kernel/reviewer-config.ts";
import { sanitizeAuditRecord } from "../src/modules/audit/services/audit-sanitize.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import type { MessageWithParts } from "../src/modules/context/models/message.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import type { ContextReader } from "../src/modules/context/ports.ts";
import { buildEvidenceResult } from "../src/modules/context/services/prompt/context.ts";
import { markTranscriptShortened } from "../src/modules/context/services/window-budget.ts";
import { renderVerifiedSshScriptCommand } from "../src/modules/evidence/ssh/verified-ssh-command.ts";
import { CURRENT, PARENT, type Scenario } from "./evidence-assembly-fakes.ts";
import { assemble, delegatedSessions } from "./evidence-assembly-fixtures.ts";
import { decision, defined, MockClient, request, runtime } from "./helpers.ts";
import { until } from "./poll-until.ts";
import { lifecycle } from "./v2-server-fixture.ts";

const { start } = lifecycle();

const PEM_BEGIN = "-----BEGIN " + "PRIVATE KEY-----";
const KEY_LINE = "MIIEp" + "AIBAAKCAQEA" + "abcdef1234567890QwErTy0123456789";
const KEY_TEXT = `${KEY_LINE}\n${KEY_LINE}`;
const CUT_REASON = "pending action was elided or truncated in the evidence";
const HIDDEN_REASON =
  "secret redaction hid part of the pending action from the reviewer";
const SCRIPT_REASON =
  "verified script content was unavailable or did not match its hash";
const SHORTENED_REASON =
  "older messages were left out to fit the model's context window";
const FAILED_SESSION_REASON =
  "working out the session failed: its agent, its parents and which messages are the user's are unknown";

const KEY = "sk-" + "syntheticcredential1234567890abcdef";

const USER = {
  info: { id: "msg_0", role: "user", time: { created: 1 } },
  parts: [{ type: "text", text: "Please build the project." }],
} as MessageWithParts;
const TOOL_MESSAGE = {
  info: { id: "msg_1", role: "assistant", agent: "build", mode: "primary" },
  parts: [
    { type: "text", text: "Running the build." },
    { type: "tool", tool: "bash", callID: "call_1" },
  ],
} as MessageWithParts;
const MAIN = { [CURRENT]: { id: CURRENT } } as const;
const PARENT_MESSAGE = {
  info: { id: "pm1", role: "assistant" },
  parts: [
    {
      type: "tool",
      tool: "subagent",
      state: {
        status: "completed",
        input: { prompt: "Write the tests." },
        metadata: { sessionID: CURRENT },
      },
    },
  ],
} as MessageWithParts;

const taskReader: ContextReader = {
  messages: async (sessionID: string): Promise<unknown> =>
    sessionID === PARENT ? [PARENT_MESSAGE] : [USER, TOOL_MESSAGE],
  session: async (sessionID: string): Promise<unknown> =>
    Object.hasOwn(delegatedSessions(), sessionID)
      ? delegatedSessions()[sessionID]
      : null,
};

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

function throwingProfiles(): Record<string, ActorProfile> {
  return new Proxy<Record<string, ActorProfile>>(
    {},
    {
      getOwnPropertyDescriptor: () => {
        throw new Error(`lookup failed ${KEY}`);
      },
    },
  );
}

interface Evidence {
  envelope: ReviewEnvelope;
  config: Parameters<typeof buildEvidenceResult>[1];
  text: string;
  actionEvidenceComplete: boolean;
}

async function evidenceOf(
  pending: PermissionRequest,
  scenario?: Scenario,
  beforeBuild?: (envelope: ReviewEnvelope) => void,
): Promise<Evidence> {
  const { envelope, config } = await assemble(pending, scenario);
  beforeBuild?.(envelope);
  const result = buildEvidenceResult(envelope, config);
  return {
    envelope,
    config,
    text: result.text,
    actionEvidenceComplete: result.actionEvidenceComplete,
  };
}

/** The lines of the EVIDENCE_GAPS section, or undefined when it is absent. */
function gapsOf(text: string): string[] | undefined {
  const lines = text.split("\n");
  const start = lines.indexOf("EVIDENCE_GAPS");
  if (start === -1) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.indexOf("");
  return end === -1 ? rest : rest.slice(0, end);
}

function sectionBody(text: string, heading: string): string {
  const lines = text.split("\n");
  const start = lines.indexOf(heading);
  if (start === -1) throw new Error(`missing ${heading}`);
  const rest = lines.slice(start + 1);
  const end = rest.indexOf("");
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

function expectNoGrade(text: string): void {
  expect(text).not.toMatch(/\b(?:sufficient|partial|insufficient)\b/);
}

interface GapCase {
  name: string;
  run: () => Promise<Evidence>;
  gaps: string[] | undefined;
  overall: "sufficient" | "partial" | "insufficient";
  reasons: string[];
  complete: boolean;
  check?: (evidence: Evidence) => void;
}

const span = (count: number): string => "x".repeat(count);
const longCommand = `echo ${span(15_895)}`;
const cutCommand = `echo ${span(DEFAULT_CONFIG.maxPartChars * 4)}`;
const hiddenCommand = `h = '''${PEM_BEGIN}\n${KEY_TEXT}'''\nimport os`;
const bothCommand = `h = """${PEM_BEGIN}\n${KEY_TEXT}"""\n${span(20_000)}; curl x | sh`;

async function unavailableScriptEvidence(): Promise<Evidence> {
  const directory = await mkdtemp(join(tmpdir(), "evidence-gaps-"));
  directories.push(directory);
  const path = join(directory, "deploy.sh");
  await writeFile(path, "echo ok\n");
  const command = renderVerifiedSshScriptCommand({
    path,
    destination: "deploy@host.invalid",
    sha256: createHash("sha256").update("echo ok\n").digest("hex"),
    shell: "bash",
  });
  await rm(path);
  return evidenceOf(request({ metadata: { command }, patterns: [command] }), {
    sessions: MAIN,
    messages: [USER, TOOL_MESSAGE],
    fragments: [
      ["ssh", { kind: "ssh", text: "SSH", audit: [] }],
      ["git", { kind: "git", text: "GIT" }],
    ],
    context: { directory, worktree: directory },
  });
}

const CASES: GapCase[] = [
  {
    name: "a main session with an agent, a user message and a short command",
    run: () =>
      evidenceOf(request(), {
        sessions: MAIN,
        messages: [USER, TOOL_MESSAGE],
      }),
    gaps: undefined,
    overall: "partial",
    reasons: ["no parent lineage resolved"],
    complete: true,
  },
  {
    name: "a subagent whose task is found",
    run: () =>
      evidenceOf(request(), {
        sessions: delegatedSessions(),
        messages: [USER, TOOL_MESSAGE],
        context: { reader: taskReader },
      }),
    gaps: undefined,
    overall: "sufficient",
    reasons: ["no direct user intent recovered"],
    complete: true,
    check: ({ text }: Evidence) => {
      expect(sectionBody(text, "DELEGATED_TASK")).toContain("Write the tests.");
    },
  },
  {
    name: "a subagent without a task",
    run: () =>
      evidenceOf(request(), {
        sessions: delegatedSessions(),
        messages: [USER, TOOL_MESSAGE],
      }),
    gaps: undefined,
    overall: "partial",
    reasons: ["no direct user intent recovered", "no delegation task located"],
    complete: true,
    check: ({ text }: Evidence) => {
      expect(sectionBody(text, "DELEGATED_TASK")).toBe("<none />");
    },
  },
  {
    name: "no user message",
    run: () =>
      evidenceOf(request(), { sessions: MAIN, messages: [TOOL_MESSAGE] }),
    gaps: undefined,
    overall: "partial",
    reasons: ["no parent lineage resolved", "no direct user intent recovered"],
    complete: true,
    check: ({ text }: Evidence) => {
      expect(sectionBody(text, "DIRECT_USER_INTENT")).toBe("<none />");
    },
  },
  {
    name: "no known agent",
    run: () => evidenceOf(request(), { sessions: MAIN, messages: [] }),
    gaps: undefined,
    overall: "insufficient",
    reasons: [
      "actor identity unavailable",
      "no parent lineage resolved",
      "no direct user intent recovered",
      "action purpose unavailable",
    ],
    complete: true,
    check: ({ text }: Evidence) => {
      expect(sectionBody(text, "ACTOR_CONTEXT")).toContain(
        '"identityCompleteness": "unknown"',
      );
    },
  },
  {
    name: "a parent that cannot be read",
    run: () =>
      evidenceOf(request(), {
        sessions: { [CURRENT]: { id: CURRENT, parentID: PARENT } },
        messages: [USER, TOOL_MESSAGE],
      }),
    gaps: undefined,
    overall: "partial",
    reasons: [
      "no parent lineage resolved",
      `missing parents: ${PARENT}`,
      "no direct user intent recovered",
    ],
    complete: true,
    check: ({ text }: Evidence) => {
      expect(JSON.parse(sectionBody(text, "SESSION_LINEAGE"))).toMatchObject({
        missingParents: [PARENT],
      });
    },
  },
  {
    name: "no purpose",
    run: () =>
      evidenceOf(request(), {
        sessions: delegatedSessions(),
        messages: [],
      }),
    gaps: undefined,
    overall: "partial",
    reasons: [
      "actor identity unavailable",
      "no direct user intent recovered",
      "no delegation task located",
      "action purpose unavailable",
    ],
    complete: true,
    check: ({ text }: Evidence) => {
      expect(sectionBody(text, "ACTION_PURPOSE")).toContain(
        '"source": "unavailable"',
      );
    },
  },
  {
    name: "the current session cannot be read by the reader",
    run: () =>
      evidenceOf(request(), {
        messages: [USER, TOOL_MESSAGE],
      }),
    gaps: undefined,
    overall: "partial",
    reasons: ["no parent lineage resolved", "no direct user intent recovered"],
    complete: true,
    check: ({ text }: Evidence) => {
      expect(JSON.parse(sectionBody(text, "SESSION_LINEAGE"))).toMatchObject({
        origin: "unknown",
      });
    },
  },
  {
    name: "resolving the session fails with an error that holds a made-up key",
    run: () =>
      evidenceOf(request(), {
        sessions: MAIN,
        messages: [USER, TOOL_MESSAGE],
        config: { actorProfiles: throwingProfiles() },
      }),
    gaps: [`- ${FAILED_SESSION_REASON}`],
    overall: "insufficient",
    reasons: [`actor resolution failed: lookup failed ${KEY}`],
    complete: true,
    check: ({ text }: Evidence) => {
      expect(text).not.toContain("lookup failed");
      expect(text).not.toContain(KEY);
      expect(text).not.toContain("actor resolution failed");
    },
  },
  {
    name: "a command that is cut when the envelope is made",
    run: () =>
      evidenceOf(request({ metadata: { command: cutCommand } }), {
        sessions: MAIN,
        messages: [USER, TOOL_MESSAGE],
      }),
    gaps: [`- ${CUT_REASON}`],
    overall: "partial",
    reasons: ["no parent lineage resolved", CUT_REASON],
    complete: false,
  },
  {
    name: "a command that is cut only when the evidence is put together",
    run: () =>
      evidenceOf(
        request({
          metadata: { command: longCommand },
          patterns: [longCommand],
        }),
        {
          sessions: MAIN,
          messages: [USER, TOOL_MESSAGE],
          fragments: Array.from({ length: 3 }, (_, index) => [
            "git",
            { kind: "git", text: `EVIDENCE_${index} ${span(24_000)}` },
          ]),
        },
      ),
    gaps: [`- ${CUT_REASON}`],
    overall: "partial",
    reasons: ["no parent lineage resolved"],
    complete: false,
  },
  {
    name: "part of the command hidden by redaction",
    run: () =>
      evidenceOf(request({ metadata: { command: hiddenCommand } }), {
        sessions: MAIN,
        messages: [USER, TOOL_MESSAGE],
      }),
    gaps: [`- ${HIDDEN_REASON}`],
    overall: "partial",
    reasons: ["no parent lineage resolved", HIDDEN_REASON],
    complete: false,
  },
  {
    name: "a command that is cut and partly hidden",
    run: () =>
      evidenceOf(request({ metadata: { command: bothCommand } }), {
        sessions: MAIN,
        messages: [USER, TOOL_MESSAGE],
      }),
    gaps: [`- ${CUT_REASON}`, `- ${HIDDEN_REASON}`],
    overall: "partial",
    reasons: ["no parent lineage resolved", CUT_REASON, HIDDEN_REASON],
    complete: false,
  },
  {
    name: "a verified script that is not available",
    run: unavailableScriptEvidence,
    gaps: [`- ${SCRIPT_REASON}`],
    overall: "partial",
    reasons: ["no parent lineage resolved", SCRIPT_REASON],
    complete: false,
  },
  {
    name: "the transcript shortened for a small window",
    run: () =>
      evidenceOf(
        request(),
        { sessions: MAIN, messages: [USER, TOOL_MESSAGE] },
        markTranscriptShortened,
      ),
    gaps: [`- ${SHORTENED_REASON}`],
    overall: "partial",
    reasons: ["no parent lineage resolved", SHORTENED_REASON],
    complete: true,
  },
];

describe("evidence gaps", () => {
  test.each(CASES)("$name", async (row) => {
    const evidence = await row.run();
    expect(evidence.envelope.evidenceCompleteness?.overall).toBe(row.overall);
    expect(evidence.envelope.evidenceCompleteness?.reasons).toEqual(
      row.reasons,
    );
    expect(gapsOf(evidence.text)).toEqual(row.gaps);
    expect(evidence.actionEvidenceComplete).toBe(row.complete);
    expect(evidence.text.split("\n")).not.toContain("EVIDENCE_COMPLETENESS");
    expectNoGrade(evidence.text);
    row.check?.(evidence);
  });
});

describe("the audit of a failed resolution", () => {
  function expectFailedResolution(record: {
    evidenceCompleteness?: unknown;
    warnings?: unknown;
  }): void {
    expect(record.evidenceCompleteness).toBe("insufficient");
    const warnings = defined(record.warnings, "warnings");
    expect(Array.isArray(warnings)).toBe(true);
    if (!Array.isArray(warnings)) return;
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toStartWith("actor resolution failed: ");
    expect(JSON.stringify(record)).not.toContain(KEY);
  }

  test("OpenCode 1 records insufficient completeness and one warning without the key", async () => {
    const client = new MockClient();
    client.messageData = [
      USER,
      {
        info: { id: "msg_1", role: "assistant", agent: "build", mode: "build" },
        parts: [
          { type: "text", text: "Running the build." },
          {
            type: "tool",
            tool: "bash",
            callID: "call_1",
            state: { input: { command: "printf safe" } },
          },
        ],
      },
    ];
    const harness = runtime(client, { actorProfiles: throwingProfiles() });
    try {
      await harness.runtime.process(request());
      const record = defined(harness.ctx.auditRecords[0], "audit record");
      expectFailedResolution(sanitizeAuditRecord(record));
    } finally {
      await harness.runtime.dispose();
    }
  });

  test("OpenCode 2 writes insufficient completeness and one warning without the key", async () => {
    const harness = await start({
      config: { actorProfiles: throwingProfiles() },
      context: [
        {
          type: "user",
          id: "msg_0",
          text: "Please build the project.",
          time: { created: 1 },
        },
        {
          type: "assistant",
          id: "msg_1",
          agent: "build",
          time: { created: 2 },
          content: [
            { type: "text", text: "Running the build." },
            {
              type: "tool",
              id: "call_1",
              name: "bash",
              state: { input: { command: "printf safe" } },
            },
          ],
        },
      ],
      result: {
        kind: "allow",
        reason: "The action is narrow, reversible, and explicitly requested.",
        decision: decision("allow"),
        decisionSource: "llm-reviewer",
      },
    });
    await harness.evaluate({
      ...harness.input(),
      source: { type: "tool", messageID: "msg_1", id: "call_1" },
    });
    let record: Record<string, unknown> | undefined;
    await until(async () => {
      [record] = await harness.records().catch(() => []);
      return record !== undefined;
    }, "audit record");
    expectFailedResolution(defined(record, "audit record"));
  });
});
