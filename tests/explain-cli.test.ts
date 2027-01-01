import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expectLeavesWorkspace,
  type WriteEffectsLike,
} from "./write-scope-assertions.ts";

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

  test("a steering request reports its kind and strictness", async () => {
    const steering = Bun.spawn({
      cmd: ["bun", "run", "src/cli/explain.ts", "--defaults"],
      cwd: `${import.meta.dir}/..`,
      stdin: new TextEncoder().encode(
        JSON.stringify({
          action: "opencode_api",
          resources: ["POST /api/session/ses_a/model"],
          sessionID: "ses_a",
          metadata: {
            input: {
              method: "POST",
              url: "opencode:///api/session/ses_a/model",
              body: '{"model":{}}',
            },
          },
          input: { code: "return 1" },
        }),
      ),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await steering.exited).toBe(0);
    const result = JSON.parse(await new Response(steering.stdout).text());
    expect(result.sessionSteering).toEqual({
      kind: "model",
      strictness: "balanced",
    });
    expect(result.actionEvidenceComplete).toBe(true);

    const read = Bun.spawn({
      cmd: ["bun", "run", "src/cli/explain.ts", "--defaults"],
      cwd: `${import.meta.dir}/..`,
      stdin: new TextEncoder().encode(
        JSON.stringify({
          action: "read",
          resources: ["file.txt"],
          input: { path: "file.txt" },
        }),
      ),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await read.exited).toBe(0);
    const readResult = JSON.parse(await new Response(read.stdout).text());
    expect("sessionSteering" in readResult).toBe(false);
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

  async function writes(input: unknown): Promise<WriteEffectsLike> {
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
    return capability.writeEffects;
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
      const effects = await writes(build());
      expect(effects.externalWrite.value).toBe("unknown");
      expect(effects.workspaceWrite.value).toBe(true);
    },
  );

  test.each([
    ["legacy", legacy],
    ["native", native],
  ])(
    "%s request: a workdir inside the project stays a workspace write",
    async (_shape, build) => {
      const effects = await writes(build("sub"));
      expect(effects.externalWrite.value).toBe("unknown");
      expect(effects.workspaceWrite.value).toBe(true);
    },
  );

  test.each([
    ["legacy", legacy],
    ["native", native],
  ])(
    "%s request: a workdir outside the project is an external write",
    async (_shape, build) => {
      expectLeavesWorkspace(await writes(build(outside)));
    },
  );

  test.each([
    ["legacy", legacy],
    ["native", native],
  ])(
    "%s request: an unusable workdir leaves the write unresolved",
    async (_shape, build) => {
      const effects = await writes(build(7));
      expect(effects.externalWrite.value).toBe(true);
      expect(effects.workspaceWrite.value).toBe(true);
    },
  );
});
