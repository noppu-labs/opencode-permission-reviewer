import { afterEach, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PlannedGitActions } from "../src/modules/evidence/git/git-command-plan.ts";
import { plannedActions } from "../src/modules/evidence/git/git-command-plan.ts";
import { enrichGitEvidence } from "../src/modules/evidence/git/git-evidence.ts";
import { verifiedInspection } from "../src/modules/evidence/git/git-inspection-gate.ts";
import { stateRecord } from "../src/modules/evidence/git/git-state-record.ts";
import { isolateGlobalGitConfig } from "./git-remote-fixtures.ts";
import { request } from "./helpers.ts";

isolateGlobalGitConfig();

const exec = promisify(execFile);
const directories: string[] = [];
const git = async (directory: string, ...args: string[]): Promise<string> =>
  (await exec("git", ["-C", directory, ...args])).stdout.trim();

async function initialise(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  await git(directory, "init", "-b", "dev");
  await git(directory, "config", "user.name", "Fixture");
  await git(directory, "config", "user.email", "fixture@example.invalid");
}

// A superproject whose submodule configures its own clean conversion filter.
// The filter would record a marker file outside both repositories if git ran
// it, and the submodule's worktree edit keeps its size so git must hash the
// content to notice the change.
async function submoduleFixture(
  options: {
    advanceSubmodule?: boolean;
    deinit?: boolean;
    removeDirectory?: boolean;
  } = {},
): Promise<{ main: string; marker: string }> {
  const root = await mkdtemp(join(tmpdir(), "reviewer-submodule-"));
  directories.push(root);
  const marker = join(root, "MARKER");
  const origin = join(root, "sub");
  const main = join(root, "main");
  await initialise(origin);
  await writeFile(join(origin, ".gitattributes"), "f.txt filter=probe\n");
  await writeFile(join(origin, "f.txt"), "aaaa\n");
  await git(origin, "add", "-A");
  await git(origin, "commit", "-m", "sub");
  await initialise(main);
  await writeFile(join(main, "README"), "");
  await git(main, "add", "README");
  await git(main, "commit", "-m", "readme");
  await git(
    main,
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    origin,
    "sub",
  );
  await git(main, "commit", "-m", "add submodule");
  const clone = join(main, "sub");
  const probe = `touch '${marker}'; cat`;
  // The filter config is set after the commands above that touch the
  // submodule, so building the fixture never runs it.
  if (options.advanceSubmodule) {
    await git(clone, "config", "user.name", "Fixture");
    await git(clone, "config", "user.email", "fixture@example.invalid");
    await writeFile(join(clone, "g.txt"), "more\n");
    await git(clone, "add", "g.txt");
    await git(clone, "commit", "-m", "advance");
    await git(clone, "config", "filter.probe.clean", probe);
  } else if (options.removeDirectory) {
    await rm(clone, { recursive: true, force: true });
  } else if (options.deinit) {
    await git(clone, "config", "filter.probe.clean", probe);
    await git(main, "submodule", "deinit", "-f", "sub");
  } else {
    await git(clone, "config", "filter.probe.clean", probe);
    await writeFile(join(clone, "f.txt"), "bbbb\n");
    await utimes(join(clone, "f.txt"), new Date(0), new Date(0));
  }
  if (existsSync(marker))
    throw new Error("fixture ran the filter while building");
  return { main, marker };
}

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

test("verifiedInspection does not run a submodule's own conversion filter", async () => {
  const { main, marker } = await submoduleFixture();
  // Repository configuration asks for submodule inspection; the command-line
  // flag must still win.
  await git(main, "config", "diff.ignoreSubmodules", "none");
  await git(main, "config", "submodule.sub.ignore", "none");
  const result = await verifiedInspection(
    { executionDirectory: main } as PlannedGitActions,
    main,
    main,
  );
  if (!result.ok) throw new Error(result.reason);
  expect(result.status.unstaged).not.toContain("sub");
  expect(existsSync(marker)).toBe(false);
}, 30_000);

test("the affected-target diff does not run a submodule's own conversion filter", async () => {
  const { main, marker } = await submoduleFixture();
  // Isolates the diff call: it only matters once the status call is already clean.
  const planned = plannedActions("git restore -- sub", main);
  const inspection = await verifiedInspection(planned, main, main);
  if (!inspection.ok) throw new Error(inspection.reason);
  const record = await stateRecord(planned, inspection);
  expect(record.status).toBe("available");
  expect(existsSync(marker)).toBe(false);
}, 30_000);

test("no git evidence command for a repository with a submodule runs the submodule's filter", async () => {
  const { main, marker } = await submoduleFixture();
  for (const command of [
    "git add -A",
    "git commit -m x",
    "git rebase HEAD",
    "git merge dev",
    "git push origin dev",
    "git fetch origin",
    "git restore -- sub",
    "git rm -r sub",
  ]) {
    const { text } = await enrichGitEvidence(
      request({ metadata: { command }, patterns: [command] }),
      main,
      24000,
      main,
    );
    expect(text).toContain('"status": "available"');
    expect(existsSync(marker)).toBe(false);
  }
}, 60_000);

test("a submodule at a different commit is still reported as modified", async () => {
  // The submodule has a commit the superproject does not point at, so status
  // prints " M sub", parsed into `unstaged`.
  const { main } = await submoduleFixture({ advanceSubmodule: true });
  const planned = plannedActions("git add -A", main);
  const inspection = await verifiedInspection(planned, main, main);
  if (!inspection.ok) throw new Error(inspection.reason);
  expect(inspection.status.unstaged).toContain("sub");
}, 30_000);

async function snapshotFor(
  main: string,
  command: string,
): Promise<Record<string, unknown>> {
  const { text } = await enrichGitEvidence(
    request({ metadata: { command }, patterns: [command] }),
    main,
    24000,
    main,
  );
  return JSON.parse(text.split("\n").slice(1).join("\n"));
}

async function addSubdirectory(main: string): Promise<void> {
  await mkdir(join(main, "d"));
  await writeFile(join(main, "d", "inner.txt"), "inner\n");
  await git(main, "add", "d/inner.txt");
  await git(main, "commit", "-m", "subdirectory");
}

async function expectAvailable(main: string, command: string): Promise<void> {
  const { text } = await enrichGitEvidence(
    request({ metadata: { command }, patterns: [command] }),
    main,
    24000,
    main,
  );
  expect(text).toContain('"status": "available"');
}

test("an uninitialised submodule directory does not make evidence unavailable", async () => {
  const { main } = await submoduleFixture({ deinit: true });
  await expectAvailable(main, "git add -A");
  await expectAvailable(main, "git restore -- sub");
}, 30_000);

test("a missing submodule directory does not make evidence unavailable", async () => {
  const { main } = await submoduleFixture({ removeDirectory: true });
  await expectAvailable(main, "git add -A");
  await expectAvailable(main, "git restore -- sub");
}, 30_000);

test("the record lists the submodule it did not inspect, without running its filter", async () => {
  const { main, marker } = await submoduleFixture();
  const { text } = await enrichGitEvidence(
    request({ metadata: { command: "git add -A" }, patterns: ["git add -A"] }),
    main,
    24000,
    main,
  );
  const snapshot = JSON.parse(text.split("\n").slice(1).join("\n"));
  expect(snapshot.submodulesNotInspected.values).toEqual(["sub"]);
  expect(existsSync(marker)).toBe(false);
}, 30_000);

test("the record has no submodule field in a repository without submodules", async () => {
  const directory = await mkdtemp(join(tmpdir(), "reviewer-plain-"));
  directories.push(directory);
  await initialise(directory);
  await writeFile(join(directory, "a.txt"), "a\n");
  await git(directory, "add", "a.txt");
  await git(directory, "commit", "-m", "plain");
  const { text } = await enrichGitEvidence(
    request({ metadata: { command: "git add -A" }, patterns: ["git add -A"] }),
    directory,
    24000,
    directory,
  );
  const snapshot = JSON.parse(text.split("\n").slice(1).join("\n"));
  expect(snapshot.status).toBe("available");
  expect(snapshot).not.toHaveProperty("submodulesNotInspected");
}, 30_000);

test("the submodule list is read from the repository root when the command runs in a subdirectory", async () => {
  const { main, marker } = await submoduleFixture();
  await addSubdirectory(main);
  const snapshot = await snapshotFor(main, "git -C d add -A");
  expect(snapshot.submodulesNotInspected).toEqual({
    values: ["sub"],
    omitted: 0,
  });
  expect(existsSync(marker)).toBe(false);
}, 30_000);

test("the submodule list does not depend on pathspec settings in the environment", async () => {
  const { main } = await submoduleFixture();
  await addSubdirectory(main);
  const saved = process.env.GIT_LITERAL_PATHSPECS;
  process.env.GIT_LITERAL_PATHSPECS = "1";
  try {
    const snapshot = await snapshotFor(main, "git -C d add -A");
    expect(snapshot.submodulesNotInspected).toEqual({
      values: ["sub"],
      omitted: 0,
    });
  } finally {
    if (saved === undefined) delete process.env.GIT_LITERAL_PATHSPECS;
    else process.env.GIT_LITERAL_PATHSPECS = saved;
  }
}, 30_000);

test("a discard or remove target that covers a submodule marks it as not inspected", async () => {
  // The submodule's worktree has an uncommitted edit that the snapshot does
  // not look at, so the target's diff alone would read as nothing to lose.
  const { main, marker } = await submoduleFixture();
  await addSubdirectory(main);
  for (const command of [
    "git rm -rf sub",
    "git restore -- .",
    "git checkout -- ./sub/",
    "git -C d restore -- ../sub",
  ]) {
    const snapshot = await snapshotFor(main, command);
    expect(snapshot.affectedSubmodulesNotInspected).toEqual({
      values: ["sub"],
      omitted: 0,
    });
  }
  expect(existsSync(marker)).toBe(false);
}, 60_000);

test("a target outside every submodule gets no submodule marker", async () => {
  const { main } = await submoduleFixture();
  const snapshot = await snapshotFor(main, "git restore -- README");
  expect(snapshot.status).toBe("available");
  expect(snapshot).not.toHaveProperty("affectedSubmodulesNotInspected");
}, 30_000);
