import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type { CapabilityAssessment } from "../src/modules/analysis/capability/models/capability-types.ts";
import type { StartDirectory } from "../src/modules/analysis/walk/command-directories.ts";
import { analyzeBashCommand } from "../src/modules/context/services/command-evidence.ts";
import { commandStarts } from "../src/modules/context/services/command-starts.ts";
import {
  capabilityStartFor,
  startDirectoryFor,
  WORKDIR_LOOKUP_TIMEOUT_REASON,
} from "../src/modules/evidence/files/shell-workdir.ts";
import { defined, request } from "./helpers.ts";
import { expectLeavesWorkspace } from "./write-scope-assertions.ts";

const created: string[] = [];
let dir: string;
let outside: string;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "reviewer-capwd-")));
  outside = await realpath(
    await mkdtemp(join(tmpdir(), "reviewer-capwd-out-")),
  );
  created.push(dir, outside);
  await mkdir(join(dir, "sub", "deep"), { recursive: true });
  await mkdir(join(dir, "other"));
  await writeFile(join(dir, "f"), "x\n");
  await symlink(outside, join(dir, "out"));
  await symlink(join(dir, "other"), join(dir, "link"));
});

afterEach(async () => {
  await Promise.all(
    created.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

function req(command: string, workdir?: unknown): PermissionRequest {
  return request({
    patterns: [command],
    metadata: {
      command,
      ...(workdir === undefined ? {} : { toolInput: { command, workdir } }),
    },
  });
}

/** The facts the assembler would compute: the two starts, then the capability analysis. */
async function facts(
  command: string,
  workdir?: unknown,
  root: string = dir,
  worktree: string = root,
): Promise<CapabilityAssessment | undefined> {
  const r = req(command, workdir);
  const start = await startDirectoryFor(r, root);
  const capabilityStart = await capabilityStartFor(start, root, worktree);
  const { capability } = analyzeBashCommand(
    r,
    { directory: root, worktree },
    capabilityStart,
  );
  return capability;
}

describe("a relative write is classified from the stated workdir", () => {
  test("without a workdir the session directory is used", async () => {
    const c = await facts("rm foo");
    expect(c?.writeEffects.workspaceWrite.value).toBe(true);
    expect(c?.writeEffects.externalWrite.value).not.toBe(true);
  });

  test("a workdir inside the workspace stays a workspace write", async () => {
    const c = await facts("rm foo", "sub");
    expect(c?.writeEffects.workspaceWrite.value).toBe(true);
    expect(c?.writeEffects.externalWrite.value).not.toBe(true);
  });

  test("a directory outside the workspace is an external write", async () => {
    const c = await facts("rm foo", outside);
    expectLeavesWorkspace(defined(c).writeEffects);
  });

  test("a symlink inside the workspace that points outside is external", async () => {
    const c = await facts("rm foo", "out");
    expectLeavesWorkspace(defined(c).writeEffects);
  });

  test("a symlink to another place inside the workspace stays a workspace write", async () => {
    const c = await facts("rm foo", "link");
    expect(c?.writeEffects.workspaceWrite.value).toBe(true);
    expect(c?.writeEffects.externalWrite.value).not.toBe(true);
  });

  test("a target that climbs out of the workdir but stays in the workspace", async () => {
    const c = await facts("echo a > ../x", "sub");
    expect(c?.actionClass.value).toBe("workspace-write");
    expect(c?.writeEffects.workspaceWrite.value).toBe(true);
    expect(c?.writeEffects.externalWrite.value).not.toBe(true);
  });

  test("a target that climbs out of the workspace is external", async () => {
    const c = await facts("echo a > ../../x", "sub");
    expectLeavesWorkspace(defined(c).writeEffects);
  });

  test.each<[string, unknown]>([
    ["a number", 7],
    ["a NUL", "a\0b"],
    ["a missing path", "nope"],
    ["a file", "f"],
  ])(
    "an unusable workdir (%s) leaves the write possibly anywhere",
    async (_label, workdir) => {
      const c = await facts("rm foo", workdir);
      expect(c?.writeEffects.externalWrite.value).toBe(true);
      expect(c?.writeEffects.workspaceWrite.value).toBe(true);
    },
  );

  test("a session directory reached through a symlink keeps in-workspace workdirs in the workspace", async () => {
    const link = join(outside, "session-link");
    await symlink(dir, link);
    const c = await facts("rm foo", "sub", link);
    expect(c?.writeEffects.workspaceWrite.value).toBe(true);
    expect(c?.writeEffects.externalWrite.value).not.toBe(true);
    const away = await facts("rm foo", "out", link);
    expectLeavesWorkspace(defined(away).writeEffects);
  });
});

describe("capabilityStartFor", () => {
  test("a start that is unknown or is the session directory is returned as is", async () => {
    const unknown: StartDirectory = { directory: undefined, reason: "why" };
    expect(await capabilityStartFor(unknown, dir, dir)).toBe(unknown);
    const same: StartDirectory = { directory: dir };
    expect(await capabilityStartFor(same, dir, dir)).toBe(same);
  });

  test("a start inside the real worktree is expressed under the raw worktree", async () => {
    const link = join(outside, "tree-link");
    await symlink(dir, link);
    const start = { directory: join(dir, "other") };
    expect(await capabilityStartFor(start, join(link, "sub"), link)).toEqual({
      directory: join(link, "other"),
    });
  });

  test("a start outside both roots is returned unchanged", async () => {
    const start = { directory: outside };
    expect(await capabilityStartFor(start, dir, dir)).toBe(start);
  });

  test("a root that cannot be resolved is used as it is", async () => {
    const start = { directory: join(dir, "sub") };
    expect(
      await capabilityStartFor(
        start,
        join(dir, "missing"),
        join(dir, "missing"),
      ),
    ).toBe(start);
  });
});

describe("commandStarts", () => {
  const ctx = (): { directory: string; worktree: string } => ({
    directory: dir,
    worktree: dir,
  });

  test("gives the canonical start for the providers and the remapped one for the capability", async () => {
    const starts = await commandStarts(req("rm foo", "sub"), ctx(), 5000);
    expect(starts.start).toEqual({ directory: join(dir, "sub") });
    expect(starts.capabilityStart).toEqual({ directory: join(dir, "sub") });
  });

  test("a capability start that does not settle gives the unknown-start facts", async () => {
    const r = req("rm foo", "sub");
    const starts = await commandStarts(r, ctx(), 30, {
      startDirectoryFor,
      capabilityStartFor: () => new Promise(() => {}),
    });
    expect(starts.start).toEqual({ directory: join(dir, "sub") });
    expect(starts.capabilityStart).toEqual({
      directory: undefined,
      reason: WORKDIR_LOOKUP_TIMEOUT_REASON,
    });
    const { capability } = analyzeBashCommand(r, ctx(), starts.capabilityStart);
    expect(capability?.writeEffects.externalWrite.value).toBe(true);
    expect(capability?.writeEffects.workspaceWrite.value).toBe(true);
  });

  test("both lookups share one deadline", async () => {
    const began = performance.now();
    // One deadline ends near 500 ms; two separate bounds would end near 900 ms.
    const starts = await commandStarts(req("rm foo", "sub"), ctx(), 500, {
      startDirectoryFor: async (
        r: PermissionRequest,
        d: string,
      ): Promise<StartDirectory> => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return startDirectoryFor(r, d);
      },
      capabilityStartFor: () => new Promise(() => {}),
    });
    const took = performance.now() - began;
    expect(starts.start).toEqual({ directory: join(dir, "sub") });
    expect(starts.capabilityStart.directory).toBeUndefined();
    expect(took).toBeLessThan(800);
  });

  test("a start that does not settle is unknown for both", async () => {
    const starts = await commandStarts(req("rm foo", "sub"), ctx(), 30, {
      startDirectoryFor: () => new Promise(() => {}),
      capabilityStartFor,
    });
    expect(starts.start.directory).toBeUndefined();
    expect(starts.capabilityStart.directory).toBeUndefined();
    expect(starts.start.reason).toBe(WORKDIR_LOOKUP_TIMEOUT_REASON);
  });
});
