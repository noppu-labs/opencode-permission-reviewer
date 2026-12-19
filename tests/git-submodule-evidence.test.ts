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
import { request } from "./helpers.ts";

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
  options: { advanceSubmodule?: boolean; deinit?: boolean } = {},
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
  if (options.advanceSubmodule) {
    await git(clone, "config", "user.name", "Fixture");
    await git(clone, "config", "user.email", "fixture@example.invalid");
    await writeFile(join(clone, "g.txt"), "more\n");
    await git(clone, "add", "g.txt");
    await git(clone, "commit", "-m", "advance");
    await git(clone, "config", "filter.probe.clean", `touch ${marker}; cat`);
  } else if (options.deinit) {
    await git(clone, "config", "filter.probe.clean", `touch ${marker}; cat`);
    await git(main, "submodule", "deinit", "-f", "sub");
  } else {
    await git(clone, "config", "filter.probe.clean", `touch ${marker}; cat`);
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
  const result = await verifiedInspection(
    { executionDirectory: main } as PlannedGitActions,
    main,
    main,
  );
  expect(result.ok).toBe(true);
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
    await enrichGitEvidence(
      request({ metadata: { command }, patterns: [command] }),
      main,
      24000,
      main,
    );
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

test("an uninitialised submodule directory does not make evidence unavailable", async () => {
  const { main } = await submoduleFixture({ deinit: true });
  const text = (
    await enrichGitEvidence(
      request({
        metadata: { command: "git add -A" },
        patterns: ["git add -A"],
      }),
      main,
      24000,
      main,
    )
  ).text;
  expect(text).toContain('"status": "available"');
}, 30_000);
