import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFile as execFileCallback, spawn } from "node:child_process";
import {
  closeSync,
  openSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ReviewAuditRecord } from "../src/modules/audit/models/audit-record.ts";
import {
  createAuditWriter,
  DEFAULT_AUDIT_PATH,
  readAuditSummary,
} from "../src/modules/audit/services/audit.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import { GITHUB_PAT_ALPHANUMERIC } from "./fixtures/synthetic-secrets.ts";
import { defined, systemOneScores, toJsonl } from "./helpers.ts";

const execFileAsync = (cmd: string, args: string[]): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    execFileCallback(cmd, args, (error) => (error ? reject(error) : resolve()));
  });
const repoRoot = join(dirname(import.meta.path), "..");

/** `createAuditWriter` returns undefined only when auditing is off. */
function auditWriter(
  ...args: Parameters<typeof createAuditWriter>
): NonNullable<ReturnType<typeof createAuditWriter>> {
  return defined(createAuditWriter(...args), "audit writer");
}

function writerFor(
  auditPath: string,
  logger?: Parameters<typeof createAuditWriter>[1],
): ReturnType<typeof auditWriter> {
  return auditWriter({ ...DEFAULT_CONFIG, audit: true, auditPath }, logger);
}

function loggingWriter(auditPath: string): {
  logs: unknown[];
  writeAudit: ReturnType<typeof auditWriter>;
} {
  const logs: unknown[] = [];
  const writeAudit = writerFor(auditPath, (_msg, details) =>
    logs.push(details),
  );
  return { logs, writeAudit };
}

/** The single record a fresh audit file holds. */
async function readOnlyRecord(path: string): Promise<ReviewAuditRecord> {
  return JSON.parse((await readFile(path, "utf8")).trim()) as ReviewAuditRecord;
}

function record(overrides: Partial<ReviewAuditRecord> = {}): ReviewAuditRecord {
  return {
    timestamp: new Date().toISOString(),
    durationMs: 42,
    requestID: "per_1",
    sessionID: "ses_main",
    permission: "bash",
    outcome: "allow",
    reason: "narrow safe command",
    ...overrides,
  };
}

function recordLine(overrides: Partial<ReviewAuditRecord>): string {
  return toJsonl([record(overrides)]);
}

/** The out-of-window record both tail-window tests plant at offset 0. */
const headLine = recordLine({
  requestID: "per_head",
  outcome: "allow",
  permission: "bash",
  timestamp: "2020-01-01T00:00:00.000Z",
});

function writeSparse(file: string, writes: [string, number][]): void {
  const fd = openSync(file, "w");
  try {
    for (const [data, position] of writes) writeAt(fd, data, position);
  } finally {
    closeSync(fd);
  }
}

/** Write a string at an absolute file offset, looping to completion. Lets
 *  tests plant small records at far offsets so the file grows sparsely. */
function writeAt(fd: number, data: string, position: number): void {
  const buffer = Buffer.from(data, "utf8");
  let written = 0;
  while (written < buffer.length) {
    const count = writeSync(
      fd,
      buffer,
      written,
      buffer.length - written,
      position + written,
    );
    if (count === 0)
      throw new Error("short write while building sparse fixture");
    written += count;
  }
}

describe("audit writer", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "approval-reviewer-audit-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  test("returns undefined when audit is disabled", () => {
    expect(
      createAuditWriter({ ...DEFAULT_CONFIG, audit: false }),
    ).toBeUndefined();
  });

  test("appends one JSONL line per record with mode 0600", async () => {
    const auditPath = join(directory, "audit.jsonl");
    const writeAudit = writerFor(auditPath);
    await writeAudit(record({ requestID: "per_a" }));
    await writeAudit(record({ requestID: "per_b" }));
    const content = await readFile(auditPath, "utf8");
    const lines = content.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(defined(lines[0], "first audit line")).requestID).toBe(
      "per_a",
    );
    expect(JSON.parse(defined(lines[1], "second audit line")).requestID).toBe(
      "per_b",
    );
    const info = await stat(auditPath);
    expect(info.mode & 0o777).toBe(0o600);
  });

  test("preserves System One scores through the sanitiser", async () => {
    const auditPath = join(directory, "audit.jsonl");
    const writeAudit = writerFor(auditPath);
    const scores = {
      ...systemOneScores(),
      contradictions: ["a supporting classification has very low confidence"],
    };
    await writeAudit(
      record({
        reviewerModel: "openai/gpt-5.6-luna",
        reviewerEscalatedFrom: {
          model: "opencode/jev-1.13-free",
          reason: "Jev was unsure.",
        },
        systemOne: scores,
      }),
    );
    const parsed = await readOnlyRecord(auditPath);
    expect(parsed.systemOne).toEqual(scores);
    expect(parsed.reviewerEscalatedFrom).toEqual({
      model: "opencode/jev-1.13-free",
      reason: "Jev was unsure.",
    });
  });

  test("keeps the hand-off trigger and resolution and bounds and redacts config warnings", async () => {
    const auditPath = join(directory, "audit.jsonl");
    const writeAudit = writerFor(auditPath);
    await writeAudit(
      record({
        reviewerEscalatedFrom: {
          model: "opencode/jev-1.13-free",
          reason: "System One failed.",
          trigger: "jev-failure",
        },
        resolution: "reasoning-unavailable",
        configWarnings: [
          `systemOneProvider is inactive: config.model "acme/${GITHUB_PAT_ALPHANUMERIC}" is not a System One model on provider "acme"`,
          "w".repeat(5_000),
        ],
      }),
    );
    const parsed = await readOnlyRecord(auditPath);
    expect(parsed.reviewerEscalatedFrom?.trigger).toBe("jev-failure");
    expect(parsed.resolution).toBe("reasoning-unavailable");
    const [secret, long] = defined(parsed.configWarnings, "configWarnings");
    expect(secret).not.toContain(GITHUB_PAT_ALPHANUMERIC);
    expect(secret).toStartWith("systemOneProvider is inactive");
    expect(defined(long, "long warning").length).toBeLessThanOrEqual(2_001);
  });

  test("adds no config warnings key when the record has none", async () => {
    const auditPath = join(directory, "audit.jsonl");
    await writerFor(auditPath)(record());
    expect(
      Object.hasOwn(await readOnlyRecord(auditPath), "configWarnings"),
    ).toBe(false);
  });

  test("bounds and redacts the provider-reported System One model ID", async () => {
    const auditPath = join(directory, "audit.jsonl");
    const writeAudit = writerFor(auditPath);
    const token = `ghp_${"A".repeat(36)}`;
    const scores = {
      ...systemOneScores(),
      returnedModel: `jev-${token}-${"x".repeat(100_000)}`,
    };
    await writeAudit(record({ systemOne: scores }));
    const line = (await readFile(auditPath, "utf8")).trim();
    expect(line).not.toContain(token);
    const parsed = JSON.parse(line) as ReviewAuditRecord;
    const returnedModel = defined(parsed.systemOne, "systemOne").returnedModel;
    expect(returnedModel.startsWith("jev-[REDACTED:github]-x")).toBe(true);
    expect(returnedModel.length).toBeLessThanOrEqual(129);
    expect({
      ...parsed.systemOne,
      returnedModel: scores.returnedModel,
    }).toEqual(scores);
  });

  test("lazily creates nested directories", async () => {
    const auditPath = join(directory, "nested", "deep", "audit.jsonl");
    const writeAudit = writerFor(auditPath);
    await writeAudit(record());
    const content = await readFile(auditPath, "utf8");
    expect(content.trim().length).toBeGreaterThan(0);
  });

  test("bounds CRLF/newlines to spaces and truncates to 2000 chars", async () => {
    const auditPath = join(directory, "audit.jsonl");
    const writeAudit = writerFor(auditPath);
    const longReason = `a\r\nb\nc${"x".repeat(3_000)}`;
    await writeAudit(record({ reason: longReason }));
    const parsed = await readOnlyRecord(auditPath);
    expect(parsed.reason).not.toContain("\n");
    expect(parsed.reason).not.toContain("\r");
    expect(parsed.reason.length).toBeLessThanOrEqual(2_001); // 2000 + ellipsis
    expect(parsed.reason.endsWith("…")).toBe(true);
  });

  test("short reason is preserved (CRLF -> space normalization)", async () => {
    const auditPath = join(directory, "audit.jsonl");
    const writeAudit = writerFor(auditPath);
    await writeAudit(record({ reason: "line1\r\nline2\nline3" }));
    expect((await readOnlyRecord(auditPath)).reason).toBe("line1 line2 line3");
  });

  test("trims whitespace and preserves exact 2000 char boundary", async () => {
    const auditPath = join(directory, "audit.jsonl");
    const writeAudit = writerFor(auditPath);
    const exactly2000 = "a".repeat(2_000);
    await writeAudit(record({ reason: `  ${exactly2000}  ` }));
    const parsed = await readOnlyRecord(auditPath);
    expect(parsed.reason).toBe(exactly2000);
    expect(parsed.reason.length).toBe(2_000);
  });

  test("logger is called on append failure but does not throw", async () => {
    // Use a directory path as auditPath so appendFile fails with EISDIR.
    await mkdir(join(directory, "dir-as-file"));
    const auditPath = join(directory, "dir-as-file");
    const { logs, writeAudit } = loggingWriter(auditPath);
    await expect(writeAudit(record())).resolves.toBeUndefined();
    expect(logs.length).toBeGreaterThan(0);
  });

  test("a mkdir failure is logged and never thrown, and later records retry", async () => {
    // A regular file where a directory should be makes mkdir fail with
    // ENOTDIR, so the writer cannot reach the append path at all.
    const blocker = join(directory, "blocker");
    await writeFile(blocker, "x");
    const auditPath = join(blocker, "nested", "audit.jsonl");
    const { logs: details, writeAudit } = loggingWriter(auditPath);
    await expect(
      writeAudit(record({ requestID: "per_lost_1" })),
    ).resolves.toBeUndefined();
    // The failure is not sticky: every record logs, and the writer recovers
    // once the directory can be created.
    await expect(
      writeAudit(record({ requestID: "per_lost_2" })),
    ).resolves.toBeUndefined();
    expect(details.length).toBeGreaterThanOrEqual(2);
    await rm(blocker, { force: true });
    await writeAudit(record({ requestID: "per_recovered" }));
    expect((await readOnlyRecord(auditPath)).requestID).toBe("per_recovered");
  });

  test("a symlinked audit path is rejected without throwing and the target is untouched", async () => {
    const target = join(directory, "target.jsonl");
    await writeFile(target, "");
    await symlink(target, join(directory, "audit.jsonl"));
    const { logs, writeAudit } = loggingWriter(join(directory, "audit.jsonl"));
    await expect(writeAudit(record())).resolves.toBeUndefined();
    expect(logs.length).toBeGreaterThan(0);
    // The record is lost rather than written through the link.
    expect(await readFile(target, "utf8")).toBe("");
  });

  test("a non-regular audit path is rejected without throwing", async () => {
    // A character device opens fine but fails the regular-file check, the
    // same path a FIFO or socket takes after a successful non-blocking open.
    const { logs, writeAudit } = loggingWriter("/dev/null");
    await expect(writeAudit(record())).resolves.toBeUndefined();
    expect(logs.length).toBeGreaterThan(0);
  });

  test("a readerless FIFO audit path fails fast instead of blocking the writer", async () => {
    // The dangerous shape is a FIFO at the audit path with no reader: a
    // blocking write-open would hang the host forever before the
    // regular-file check could run. The open is non-blocking, so the append
    // must fail (and be swallowed) promptly. Runs in a subprocess with its
    // own timeout: a regression to a blocking open shows up as the child
    // being killed, not as a hung test runner.
    const fifoPath = join(directory, "audit.jsonl");
    await execFileAsync("mkfifo", [fifoPath]);
    const child = spawn(
      process.execPath,
      [
        "-e",
        `const { createAuditWriter } = await import(${JSON.stringify(join(repoRoot, "src/modules/audit/services/audit.ts"))})
const writer = createAuditWriter({
  ...(await import(${JSON.stringify(join(repoRoot, "src/modules/config/services/config.ts"))})).DEFAULT_CONFIG,
  audit: true,
  auditPath: ${JSON.stringify(fifoPath)},
}, (_msg, details) => console.log(JSON.stringify(details)))
await writer({
  timestamp: new Date().toISOString(), durationMs: 1, requestID: "per_fifo",
  sessionID: "ses_main", permission: "bash", outcome: "allow", reason: "fifo probe",
})
console.log("DONE")`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("appendAuditLine blocked on the readerless FIFO"));
      }, 8_000);
      child.on("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      child.on("error", reject);
    });
    expect(exitCode).toBe(0);
    expect(stdout).toContain("DONE");
  }, 30_000);

  test("a pre-existing group-readable audit file is tightened to 0600 on append", async () => {
    const auditPath = join(directory, "audit.jsonl");
    await writeFile(auditPath, "");
    await chmod(auditPath, 0o644);
    const writeAudit = writerFor(auditPath);
    await writeAudit(record({ requestID: "per_keep" }));
    const handle = await open(auditPath, "r");
    try {
      const info = await handle.stat();
      expect(info.mode & 0o777).toBe(0o600);
      const parsed = JSON.parse(
        (await readFile(handle, "utf8")).trim(),
      ) as ReviewAuditRecord;
      expect(parsed.requestID).toBe("per_keep");
    } finally {
      await handle.close();
    }
  });

  test("mode 0600 is re-asserted when the file is loosened between appends", async () => {
    const auditPath = join(directory, "audit-loosened.jsonl");
    const writeAudit = writerFor(auditPath);
    await writeAudit(record({ requestID: "loose_1" }));
    // An external process loosens the file mid-life.
    await chmod(auditPath, 0o644);
    await writeAudit(record({ requestID: "loose_2" }));
    const handle = await open(auditPath, "r");
    try {
      const info = await handle.stat();
      expect(info.mode & 0o777).toBe(0o600);
      const lines = (await readFile(handle, "utf8")).trim().split("\n");
      expect(lines).toHaveLength(2);
      expect(
        (
          JSON.parse(
            defined(lines[1], "second audit line"),
          ) as ReviewAuditRecord
        ).requestID,
      ).toBe("loose_2");
    } finally {
      await handle.close();
    }
  });

  test("expandHome handles ~ and ~/ paths without throwing", async () => {
    // We cannot write to real ~ in test, but we can verify that `~` and `~/...`
    // are resolved (not treated as relative) — by checking the writer is created
    // and that it does not synchronously throw. We do not actually write to ~.
    expect(
      createAuditWriter({ ...DEFAULT_CONFIG, audit: true, auditPath: "~" }),
    ).toBeDefined();
    expect(
      createAuditWriter({
        ...DEFAULT_CONFIG,
        audit: true,
        auditPath: "~/approval-reviewer-test-noop.jsonl",
      }),
    ).toBeDefined();
    // Ensure DEFAULT_AUDIT_PATH uses ~ prefix convention.
    expect(DEFAULT_AUDIT_PATH.startsWith("~")).toBe(true);
  });

  test("concurrent writes are serialized via mkdir once", async () => {
    const auditPath = join(directory, "audit.jsonl");
    const writeAudit = writerFor(auditPath);
    await Promise.all([
      writeAudit(record({ requestID: "per_1" })),
      writeAudit(record({ requestID: "per_2" })),
      writeAudit(record({ requestID: "per_3" })),
    ]);
    const lines = (await readFile(auditPath, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(3);
    const ids = lines
      .map((l) => (JSON.parse(l) as ReviewAuditRecord).requestID)
      .sort();
    expect(ids).toEqual(["per_1", "per_2", "per_3"]);
  });

  test("absolute non-tilde path is resolved", async () => {
    const auditPath = join(directory, "explicit.jsonl");
    const writeAudit = writerFor(auditPath);
    await writeAudit(record({ requestID: "per_x" }));
    expect((await readOnlyRecord(auditPath)).requestID).toBe("per_x");
  });
});

describe("audit summary hardening", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "approval-reviewer-summary-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  test("exposes truncated=false for a fully-read file and never throws on an unreadable path", async () => {
    const file = join(directory, "audit.jsonl");
    await mkdir(file, { recursive: true }); // a directory: exists but unreadable as a file
    const summary = readAuditSummary(file);
    expect(summary.exists).toBe(false);
    expect(summary.truncated).toBe(false);
    expect(summary.validRecords).toBe(0);
  });

  test("a symlinked audit file reads as missing instead of following the link", async () => {
    const target = join(directory, "target.jsonl");
    writeFileSync(target, recordLine({ requestID: "per_link" }));
    await symlink(target, join(directory, "audit.jsonl"));
    const summary = readAuditSummary(join(directory, "audit.jsonl"));
    expect(summary.exists).toBe(false);
    expect(summary.validRecords).toBe(0);
  });

  test("coerces a non-string actor name instead of throwing in the sort", () => {
    const file = join(directory, "audit.jsonl");
    const token = GITHUB_PAT_ALPHANUMERIC;
    writeFileSync(
      file,
      toJsonl([
        {
          timestamp: "2026-01-01T00:00:00.000Z",
          requestID: "r1",
          sessionID: "s1",
          permission: "bash",
          outcome: "allow",
          reason: "ok",
          actor: { name: 42, profile: "unknown" },
        },
        {
          timestamp: "2026-01-01T00:01:00.000Z",
          requestID: "r2",
          sessionID: "s2",
          permission: "bash",
          outcome: "deny",
          reason: `credential ${token}`,
          actor: { name: 42, profile: "unknown" },
        },
      ]),
    );
    const summary = readAuditSummary(file);
    expect(summary.validRecords).toBe(2);
    const unknownActor = defined(
      summary.unknownActorNames[0],
      "unknown actor name",
    );
    expect(unknownActor.name).toBe("42");
    expect(unknownActor.count).toBe(2);
  });

  test("summarizes only the bounded tail when the file exceeds the read cap", async () => {
    // Mirrors AUDIT_READ_CAP_BYTES in src/modules/audit/services/audit.ts. The file is built
    // sparsely: one header line at offset 0, a hole of unwritten zeros,
    // and the tail block at a far offset, so no 64 MiB buffer is allocated
    // by the test itself. A leading newline isolates the zero hole from
    // the first tail line, so the partial-line strip only eats garbage.
    const CAP = 64 * 1024 * 1024;
    const file = join(directory, "audit.jsonl");
    const tailLines = [1, 2, 3].map((i) =>
      recordLine({
        requestID: `per_tail_${i}`,
        outcome: "deny",
        permission: "read",
        timestamp: `2026-05-0${i}T00:00:00.000Z`,
      }),
    );
    writeSparse(file, [
      [headLine, 0],
      [`\n${tailLines.join("")}`, CAP + 1024],
    ]);
    const summary = readAuditSummary(file);
    expect(summary.exists).toBe(true);
    expect(summary.truncated).toBe(true);
    expect(summary.validRecords).toBe(3);
    expect(summary.totalLines).toBe(3);
    expect(summary.invalidLines).toBe(0);
    // The header line is outside the window: no trace of it remains.
    expect(summary.byOutcome).toEqual({ deny: 3 });
    expect(summary.byPermission).toEqual({ read: 3 });
    expect(summary.firstTimestamp).toBe("2026-05-01T00:00:00.000Z");
    expect(summary.lastTimestamp).toBe("2026-05-03T00:00:00.000Z");
  }, 30_000);

  test("keeps a complete first line when the tail window starts at a line boundary", async () => {
    // Same sparse layout, but the window is aligned so its first byte is
    // the start of a whole line: a newline is planted at offset - 1 and a
    // complete boundary record at offset. The reader must keep it instead
    // of stripping it as a partial line.
    const CAP = 64 * 1024 * 1024;
    const file = join(directory, "audit.jsonl");
    const boundaryLine = recordLine({
      requestID: "per_boundary",
      outcome: "allow",
      permission: "write",
      timestamp: "2026-06-01T00:00:00.000Z",
    });
    const tailLines = [1, 2].map((i) =>
      recordLine({
        requestID: `per_tail_${i}`,
        outcome: "deny",
        permission: "read",
        timestamp: `2026-06-0${i + 1}T00:00:00.000Z`,
      }),
    );
    const tailStart = CAP + 4096;
    const tailBlock = `\n${tailLines.join("")}`;
    const size = tailStart + Buffer.byteLength(tailBlock, "utf8");
    const offset = size - CAP;
    writeSparse(file, [
      [headLine, 0],
      [tailBlock, tailStart],
      ["\n", offset - 1],
      [boundaryLine, offset],
    ]);
    const summary = readAuditSummary(file);
    expect(summary.exists).toBe(true);
    expect(summary.truncated).toBe(true);
    // Boundary record plus the two tail records; the zero hole between
    // them counts as a single invalid line.
    expect(summary.validRecords).toBe(3);
    expect(summary.totalLines).toBe(4);
    expect(summary.invalidLines).toBe(1);
    expect(summary.byPermission).toEqual({ read: 2, write: 1 });
    expect(summary.byOutcome).toEqual({ allow: 1, deny: 2 });
    expect(summary.firstTimestamp).toBe("2026-06-01T00:00:00.000Z");
    expect(summary.lastTimestamp).toBe("2026-06-03T00:00:00.000Z");
  }, 30_000);

  test("counts hand-off triggers and resolutions and skips values that are not strings", async () => {
    const file = join(directory, "audit.jsonl");
    const jev = { model: "opencode/jev-1.13-free", reason: "r" };
    await writeFile(
      file,
      toJsonl([
        record({
          reviewerEscalatedFrom: { ...jev, trigger: "jev-failure" },
          resolution: "reasoning-unavailable",
        }),
        record({ reviewerEscalatedFrom: { ...jev, trigger: "jev-failure" } }),
        record({ outcome: "escalate", resolution: "budget-exhausted" }),
        {
          ...record(),
          reviewerEscalatedFrom: { ...jev, trigger: 7 },
          resolution: ["reviewer"],
        },
        { ...record(), reviewerEscalatedFrom: "jev-escalate" },
      ]),
    );
    const summary = readAuditSummary(file);
    expect(summary.byHandoffTrigger).toEqual({ "jev-failure": 2 });
    expect(summary.byResolution).toEqual({
      "reasoning-unavailable": 1,
      "budget-exhausted": 1,
    });
  });
});

describe("audit writer nested redaction", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "approval-reviewer-nested-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  test("policyTrace rule reasons and ask decisions are redacted, structure preserved", async () => {
    const file = join(directory, "audit.jsonl");
    const writer = auditWriter({ ...DEFAULT_CONFIG, auditPath: file });
    const token = GITHUB_PAT_ALPHANUMERIC;
    await writer(
      record({
        policyTrace: {
          effectivePolicyHash: "abcd",
          matchedRules: [
            {
              id: "r1",
              source: "global",
              effect: "deny",
              reason: `token ${token}`,
            },
          ],
          finalRoute: "deny",
          mode: "enforce",
        },
        askDecisions: [
          {
            at: 1,
            label: `use ${token}`,
            question: `use ${token}?`,
            answer: "yes",
          },
        ],
      }),
    );
    const written = readFileSync(file, "utf8");
    expect(written).not.toContain(token);
    expect(written).toContain("[REDACTED");
    expect(written).toContain('"effectivePolicyHash":"abcd"');
    expect(written).toContain('"id":"r1"');
    expect(written).toContain('"answer":"yes"');
    expect(written).toContain('"sessionID":"ses_main"');
  });

  test("reviewerRationale is bounded and redacted like reason", async () => {
    const file = join(directory, "audit.jsonl");
    const writer = auditWriter({ ...DEFAULT_CONFIG, auditPath: file });
    const token = GITHUB_PAT_ALPHANUMERIC;
    await writer(
      record({ reviewerRationale: `token ${token} ${"x".repeat(3_000)}` }),
    );
    const written = readFileSync(file, "utf8");
    expect(written).not.toContain(token);
    expect(written).toContain("[REDACTED");
    const parsed = JSON.parse(written.trim()) as ReviewAuditRecord;
    const rationale = defined(parsed.reviewerRationale, "reviewerRationale");
    expect(rationale.length).toBeLessThanOrEqual(2_001);
    expect(rationale.endsWith("…")).toBe(true);
  });

  test("a long reviewerRationale with a credential is stored redacted", async () => {
    const file = join(directory, "audit.jsonl");
    const writer = auditWriter({ ...DEFAULT_CONFIG, auditPath: file });
    const token = GITHUB_PAT_ALPHANUMERIC;
    const rationale = `${"a".repeat(1_980)} ${token} ${"b".repeat(1_000)}`;
    await writer(record({ reviewerRationale: rationale }));
    const written = readFileSync(file, "utf8");
    for (let index = 0; index + 8 <= token.length; index += 1)
      expect(written).not.toContain(token.slice(index, index + 8));
    const parsed = JSON.parse(written.trim()) as ReviewAuditRecord;
    const bounded = defined(parsed.reviewerRationale, "reviewerRationale");
    expect(bounded.length).toBeLessThanOrEqual(2_001);
  });
});
