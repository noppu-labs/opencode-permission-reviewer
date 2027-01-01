import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toJsonl } from "./helpers.ts";

const CWD = `${import.meta.dir}/..`;

function run(
  args: string[],
  env?: Record<string, string>,
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  const proc = Bun.spawn({
    cmd: ["bun", "run", "src/cli/explain.ts", ...args],
    cwd: CWD,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...env },
  });
  return Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]).then(([exitCode, stdout, stderr]) => ({ exitCode, stdout, stderr }));
}

describe("doctor", () => {
  test("reports versions, config sources, and audit writability offline", async () => {
    const home = mkdtempSync(join(tmpdir(), "reviewer-doc-"));
    try {
      const { exitCode, stderr } = await run(["doctor"], { HOME: home });
      expect(exitCode).toBe(0);
      expect(stderr).toContain("opencode");
      expect(stderr).toContain("model:");
      expect(stderr).toContain("mode:       observe");
      expect(stderr).toContain("declarative rules audited only");
      expect(stderr).toContain("reviewer auto-allow/deny remains active");
      expect(stderr).toContain("writable:   yes");
    } finally {
      rmSync(home, { recursive: true });
    }
  }, 15_000);

  test("--json emits valid JSON", async () => {
    const home = mkdtempSync(join(tmpdir(), "reviewer-doc-"));
    try {
      const { exitCode, stdout } = await run(["doctor", "--json"], {
        HOME: home,
      });
      expect(exitCode).toBe(0);
      const report = JSON.parse(stdout);
      expect(report.version.package).toBeTruthy();
      expect(report.config.model).toBe("session");
      expect(report.config.enforcementMode).toBe("observe");
    } finally {
      rmSync(home, { recursive: true });
    }
  }, 15_000);

  describe("systemOneProvider", () => {
    function withGlobalConfig(config: Record<string, unknown>): {
      home: string;
    } {
      const home = mkdtempSync(join(tmpdir(), "reviewer-doc-"));
      const dir = join(home, ".config", "opencode");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "permission-reviewer.jsonc"),
        JSON.stringify(config),
      );
      return { home };
    }

    test("shows the configured provider with the base URL origin only", async () => {
      const keyValue = "synthetic-doctor-key-value";
      const { home } = withGlobalConfig({
        systemOneProvider: {
          providerID: "omniroute",
          modelIDs: ["decision-1"],
          baseURL: "https://gw.example.com/secret-token/v1",
          apiKeyEnv: "SYNTHETIC_DOCTOR_KEY",
        },
      });
      try {
        const env = { HOME: home, SYNTHETIC_DOCTOR_KEY: keyValue };
        const json = await run(["doctor", "--json"], env);
        expect(json.exitCode).toBe(0);
        expect(JSON.parse(json.stdout).config.systemOneProvider).toEqual({
          providerID: "omniroute",
          modelIDs: ["decision-1"],
          baseURLOrigin: "https://gw.example.com",
          baseURLSource: "systemOneProvider.baseURL",
          apiKeyEnv: "SYNTHETIC_DOCTOR_KEY",
          keySource: "apiKeyEnv",
          allowInsecureHTTP: false,
        });
        const human = await run(["doctor"], env);
        expect(human.stderr).toContain(
          "  system one: omniroute  models: decision-1  base URL: https://gw.example.com  key env: SYNTHETIC_DOCTOR_KEY",
        );
        expect(human.stderr).toContain("  system one: key from apiKeyEnv\n");
        for (const out of [
          json.stdout,
          json.stderr,
          human.stdout,
          human.stderr,
        ]) {
          expect(out).not.toContain("secret-token");
          expect(out).not.toContain(keyValue);
        }
      } finally {
        rmSync(home, { recursive: true });
      }
    }, 20_000);

    test("masks a key pasted in place of the key variable's name", async () => {
      const pasted = "PASTED_1f9c2b7d4ft8";
      const { home } = withGlobalConfig({
        systemOneProvider: { providerID: "omniroute", apiKeyEnv: pasted },
      });
      try {
        const [json, human] = await Promise.all([
          run(["doctor", "--json"], { HOME: home }),
          run(["doctor"], { HOME: home }),
        ]);
        expect(JSON.parse(json.stdout).config.systemOneProvider.apiKeyEnv).toBe(
          "PAST…",
        );
        expect(human.stderr).toContain("  key env: PAST…");
        for (const out of [
          json.stdout,
          json.stderr,
          human.stdout,
          human.stderr,
        ])
          expect(out).not.toContain(pasted);
      } finally {
        rmSync(home, { recursive: true });
      }
    }, 20_000);

    test("names the host provider config when no baseURL or key variable is set", async () => {
      const { home } = withGlobalConfig({
        systemOneProvider: { providerID: "omniroute" },
      });
      try {
        const json = await run(["doctor", "--json"], { HOME: home });
        expect(JSON.parse(json.stdout).config.systemOneProvider).toEqual({
          providerID: "omniroute",
          modelIDs: null,
          baseURLOrigin: null,
          baseURLSource: "host provider config (read at review time)",
          apiKeyEnv: null,
          keySource: "host provider settings (read at review time)",
          allowInsecureHTTP: false,
        });
        const human = await run(["doctor"], { HOME: home });
        expect(human.stderr).toContain(
          "  system one: omniroute  models: all  base URL: host provider config  key env: host provider config",
        );
        expect(human.stderr).toContain(
          "  system one: key from host provider settings (read at review time)",
        );
        expect(human.stderr).not.toContain("key from none");
      } finally {
        rmSync(home, { recursive: true });
      }
    }, 20_000);

    test("says when plain http is allowed", async () => {
      const { home } = withGlobalConfig({
        systemOneProvider: {
          providerID: "omniroute",
          baseURL: "http://10.0.0.5:8080",
          allowInsecureHTTP: true,
        },
      });
      try {
        const human = await run(["doctor"], { HOME: home });
        expect(human.stderr).toContain(
          "base URL: http://10.0.0.5:8080  key env: host provider config\n  system one: plain http allowed",
        );
      } finally {
        rmSync(home, { recursive: true });
      }
    }, 20_000);

    test("is null and prints no line when unset", async () => {
      const home = mkdtempSync(join(tmpdir(), "reviewer-doc-"));
      try {
        const json = await run(["doctor", "--json"], { HOME: home });
        expect(JSON.parse(json.stdout).config.systemOneProvider).toBeNull();
        const human = await run(["doctor"], { HOME: home });
        expect(human.stderr).not.toContain("system one:");
      } finally {
        rmSync(home, { recursive: true });
      }
    }, 20_000);
  });

  test("rejects an unknown flag with exit 2", async () => {
    const { exitCode } = await run(["doctor", "--bogus"]);
    expect(exitCode).toBe(2);
  }, 10_000);
});

describe("config print-effective", () => {
  test("prints the resolved config and effective policy hash", async () => {
    const home = mkdtempSync(join(tmpdir(), "reviewer-cfg-"));
    try {
      const { exitCode, stdout } = await run(["config", "print-effective"], {
        HOME: home,
      });
      expect(exitCode).toBe(0);
      const report = JSON.parse(stdout);
      expect(report.command).toBe("print-effective");
      expect(report.config.model).toBe("session");
      expect(report.policy.ruleCount).toBe(0);
      expect(report.policy.effectivePolicyHash).toMatch(/^[0-9a-f]{16}$/);
    } finally {
      rmSync(home, { recursive: true });
    }
  }, 15_000);

  test("requires the print-effective subcommand", async () => {
    const { exitCode } = await run(["config"]);
    expect(exitCode).toBe(2);
  }, 10_000);
});

describe("audit report", () => {
  test("summarizes a fixture JSONL file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reviewer-aud-"));
    try {
      const file = join(dir, "audit.jsonl");
      const v2 = (
        overrides: Record<string, unknown>,
      ): Record<string, unknown> => ({
        schemaVersion: 2,
        timestamp: "2026-01-01T00:00:00.000Z",
        ...overrides,
      });
      writeFileSync(
        file,
        `${toJsonl([
          v2({
            requestID: "r1",
            sessionID: "s1",
            permission: "bash",
            outcome: "allow",
            reason: "ok",
            decisionSource: "llm-reviewer",
            riskLevel: "low",
          }),
          v2({
            requestID: "r2",
            sessionID: "s1",
            permission: "bash",
            outcome: "deny",
            reason: "no",
            decisionSource: "emergency-brake",
            riskLevel: "critical",
          }),
        ])}{not valid json}\n`,
      );
      const { exitCode, stdout } = await run([
        "audit",
        "report",
        "--path",
        file,
        "--json",
      ]);
      expect(exitCode).toBe(0);
      const summary = JSON.parse(stdout);
      expect(summary.exists).toBe(true);
      expect(summary.validRecords).toBe(2);
      expect(summary.invalidLines).toBe(1);
      expect(summary.byDecisionSource).toEqual({
        "llm-reviewer": 1,
        "emergency-brake": 1,
      });
      expect(summary.byOutcome).toEqual({ allow: 1, deny: 1 });
    } finally {
      rmSync(dir, { recursive: true });
    }
  }, 15_000);

  test("old and new records with reviewer rating fields count the same", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reviewer-aud-"));
    try {
      const file = join(dir, "audit.jsonl");
      const oldRecord = {
        schemaVersion: 3,
        timestamp: "2026-01-01T00:00:00.000Z",
        requestID: "r1",
        sessionID: "s1",
        permission: "bash",
        outcome: "allow",
        reason: "ok",
        decisionSource: "llm-reviewer",
        riskLevel: "low",
      };
      const newRecord = {
        ...oldRecord,
        requestID: "r2",
        reviewerEvidence: "partial",
        reviewerRationale: "The command only prints a fixed string.",
      };
      writeFileSync(file, toJsonl([oldRecord, newRecord]));
      const { exitCode, stdout } = await run([
        "audit",
        "report",
        "--path",
        file,
        "--json",
      ]);
      expect(exitCode).toBe(0);
      const withNew = JSON.parse(stdout);
      writeFileSync(file, toJsonl([oldRecord, oldRecord]));
      const withoutNew = JSON.parse(
        (await run(["audit", "report", "--path", file, "--json"])).stdout,
      );
      expect(withNew.validRecords).toBe(2);
      expect(withNew).toEqual(withoutNew);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("exit 1 when the audit file is missing", async () => {
    const { exitCode, stderr } = await run([
      "audit",
      "report",
      "--path",
      "/no/such/file.jsonl",
    ]);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("no such file");
  }, 10_000);
});
