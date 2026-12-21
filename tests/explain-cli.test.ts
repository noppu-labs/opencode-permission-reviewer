import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("explain CLI", () => {
  test("native inputs preserve evidence completeness without treating resources as shell commands", async () => {
    for (const input of [
      { action: "shell", resources: ["printf *"] },
      { action: "read", resources: ["file.txt"], input: { path: "file.txt" } },
    ]) {
      const proc = Bun.spawn({
        cmd: ["bun", "run", "src/cli/explain.ts", "--defaults"],
        cwd: `${import.meta.dir}/..`,
        stdin: new TextEncoder().encode(JSON.stringify(input)),
        stdout: "pipe",
        stderr: "pipe",
      });
      // Sequential: each case spawns a bun process, so running them one at a time keeps start-up load flat under CI.
      expect(await proc.exited).toBe(0);
      const result = JSON.parse(await new Response(proc.stdout).text());
      expect(result.command).toBe("");
      expect(result.nativeAction).toBe(input.action);
      expect(result.actionEvidenceComplete).toBe(input.action === "read");
    }
  });

  test("parses a bash fixture and prints capability + policyTrace", async () => {
    const proc = Bun.spawn({
      cmd: ["bun", "run", "src/cli/explain.ts"],
      cwd: `${import.meta.dir}/..`,
      stdin: new TextEncoder().encode(
        JSON.stringify({
          permission: "bash",
          metadata: { command: "pip install x" },
        }),
      ),
      stdout: "pipe",
      stderr: "pipe",
    });
    const exitCode = await proc.exited;
    const stdout = await new Response(proc.stdout).text();
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(stdout);
    expect(parsed.permission).toBe("bash");
    expect(parsed.capability.actionClass.value).toBe("package-management");
    expect(parsed.policyTrace.mode).toBe("observe");
    expect(parsed.policyTrace.finalRoute).toBe("review");
  });

  test("a blank command falls back to the patterns, as the review does", async () => {
    const proc = Bun.spawn({
      cmd: ["bun", "run", "src/cli/explain.ts", "--defaults"],
      cwd: `${import.meta.dir}/..`,
      stdin: new TextEncoder().encode(
        JSON.stringify({
          permission: "bash",
          metadata: { command: "  " },
          patterns: ["rm -rf build"],
        }),
      ),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await proc.exited).toBe(0);
    const parsed = JSON.parse(await new Response(proc.stdout).text());
    expect(parsed.command).toBe("rm -rf build");
    expect(parsed.capability).not.toBeNull();
  });

  test("exits 2 on invalid JSON", async () => {
    const proc = Bun.spawn({
      cmd: ["bun", "run", "src/cli/explain.ts"],
      cwd: `${import.meta.dir}/..`,
      stdin: new TextEncoder().encode("not json"),
      stdout: "pipe",
      stderr: "pipe",
    });
    const exitCode = await proc.exited;
    expect(exitCode).toBe(2);
  });

  test("exits 2 on missing permission field", async () => {
    const proc = Bun.spawn({
      cmd: ["bun", "run", "src/cli/explain.ts"],
      cwd: `${import.meta.dir}/..`,
      stdin: new TextEncoder().encode(JSON.stringify({ foo: "bar" })),
      stdout: "pipe",
      stderr: "pipe",
    });
    const exitCode = await proc.exited;
    expect(exitCode).toBe(2);
  });

  test("non-bash permission yields null capability", async () => {
    const proc = Bun.spawn({
      cmd: ["bun", "run", "src/cli/explain.ts"],
      cwd: `${import.meta.dir}/..`,
      stdin: new TextEncoder().encode(
        JSON.stringify({ permission: "edit", patterns: ["file.txt"] }),
      ),
      stdout: "pipe",
      stderr: "pipe",
    });
    const exitCode = await proc.exited;
    const stdout = await new Response(proc.stdout).text();
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(stdout);
    expect(parsed.capability).toBeNull();
  });
});

describe("explain reads the stated workdir", () => {
  let project: string;
  let outside: string;

  beforeEach(async () => {
    project = await realpath(
      await mkdtemp(join(tmpdir(), "reviewer-explain-wd-")),
    );
    outside = await realpath(
      await mkdtemp(join(tmpdir(), "reviewer-explain-wd-out-")),
    );
    await mkdir(join(project, "sub"));
  });

  afterEach(async () => {
    await Promise.all(
      [project, outside].map((path) =>
        rm(path, { recursive: true, force: true }),
      ),
    );
  });

  async function writes(
    input: unknown,
  ): Promise<{ external: unknown; workspace: unknown }> {
    const proc = Bun.spawn({
      cmd: [
        "bun",
        "run",
        "src/cli/explain.ts",
        "--defaults",
        "--project",
        project,
      ],
      cwd: `${import.meta.dir}/..`,
      stdin: new TextEncoder().encode(JSON.stringify(input)),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await proc.exited).toBe(0);
    const { capability } = JSON.parse(await new Response(proc.stdout).text());
    return {
      external: capability.writeEffects.externalWrite.value,
      workspace: capability.writeEffects.workspaceWrite.value,
    };
  }

  const legacy = (workdir?: unknown): unknown => ({
    permission: "bash",
    metadata: {
      command: "rm foo",
      ...(workdir === undefined
        ? {}
        : { toolInput: { command: "rm foo", workdir } }),
    },
  });
  const native = (workdir?: unknown): unknown => ({
    action: "shell",
    resources: ["rm foo"],
    input: { command: "rm foo", ...(workdir === undefined ? {} : { workdir }) },
  });

  test.each([
    ["legacy", legacy],
    ["native", native],
  ])(
    "%s request: without a workdir the project is the start",
    async (_shape, build) => {
      expect(await writes(build())).toEqual({
        external: "unknown",
        workspace: true,
      });
    },
  );

  test.each([
    ["legacy", legacy],
    ["native", native],
  ])(
    "%s request: a workdir inside the project stays a workspace write",
    async (_shape, build) => {
      expect(await writes(build("sub"))).toEqual({
        external: "unknown",
        workspace: true,
      });
    },
  );

  test.each([
    ["legacy", legacy],
    ["native", native],
  ])(
    "%s request: a workdir outside the project is an external write",
    async (_shape, build) => {
      const result = await writes(build(outside));
      expect(result.external).toBe(true);
      expect(result.workspace).not.toBe(true);
    },
  );

  test.each([
    ["legacy", legacy],
    ["native", native],
  ])(
    "%s request: an unusable workdir leaves the write unresolved",
    async (_shape, build) => {
      expect(await writes(build(7))).toEqual({
        external: true,
        workspace: true,
      });
    },
  );
});
