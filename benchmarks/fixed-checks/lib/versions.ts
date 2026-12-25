import { mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isChildAnswer } from "./child-answer.ts";
import type { CheckedCommand, SettingsName } from "./core.ts";
import { git } from "./git.ts";
import { PRETEND_HOME } from "./open-version.ts";
import type { ChildAnswer } from "./run-version.ts";

export interface VersionSource {
  root: string;
  name: string;
}

export interface CommandInput {
  id: string;
  command: string;
  workdir?: string;
}

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const VERSIONS_DIR = join(REPO_ROOT, "benchmarks/fixed-checks/.versions");
const RUN_VERSION = join(import.meta.dir, "run-version.ts");

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

async function existsDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export function resolveCommit(ref: string, repoDir: string): string {
  try {
    return git(repoDir, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${ref}^{commit}`,
    ]);
  } catch {
    throw new Error(`Unknown version: ${ref}`);
  }
}

function tagPointsTo(ref: string, commit: string, repoDir: string): boolean {
  return git(repoDir, ["tag", "--points-at", commit, "--list", ref]) === ref;
}

function nameFor(ref: string, commit: string, repoDir: string): string {
  const short = git(repoDir, ["rev-parse", "--short", commit]);
  const lower = ref.toLowerCase();
  if (/^[0-9a-f]+$/.test(lower) && commit.startsWith(lower)) return short;
  if (tagPointsTo(ref, commit, repoDir)) return ref;
  return `${ref} ${short}`;
}

export async function unpackVersion(
  ref: string,
  repoDir: string = REPO_ROOT,
): Promise<VersionSource> {
  const root = resolve(repoDir);
  if (ref === ".") return { root, name: "working copy" };
  const commit = resolveCommit(ref, root);
  const name = nameFor(ref, commit, root);
  const target = join(VERSIONS_DIR, commit);
  if (await existsDir(target)) return { root: target, name };
  await mkdir(VERSIONS_DIR, { recursive: true });
  const temp = await mkdtemp(join(VERSIONS_DIR, "unpack-"));
  try {
    const archive = join(temp, ".archive.tar");
    git(root, [
      "archive",
      "--format=tar",
      "-o",
      archive,
      commit,
      "src",
      "package.json",
    ]);
    const tar = Bun.spawnSync(["tar", "-xf", archive, "-C", temp]);
    if (tar.exitCode !== 0) {
      throw new Error(oneLine(tar.stderr.toString()));
    }
    await rm(archive, { force: true });
    try {
      await rename(temp, target);
      return { root: target, name };
    } catch (error) {
      if (!(await existsDir(target))) throw error;
      await rm(temp, { recursive: true, force: true });
      return { root: target, name };
    }
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}

export async function runVersion(
  source: VersionSource,
  settings: SettingsName,
  rows: readonly CommandInput[],
): Promise<CheckedCommand[]> {
  const proc = Bun.spawn(
    [process.execPath, "--no-env-file", RUN_VERSION, source.root, settings],
    {
      cwd: "/",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: PRETEND_HOME,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
      },
      stdin: new TextEncoder().encode(JSON.stringify(rows)),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const failureMessage = `${source.name}: exit ${code}: ${oneLine(stderr)}`;
  let answer: ChildAnswer | undefined;
  try {
    const parsed: unknown = JSON.parse(stdout);
    answer = isChildAnswer(parsed) ? parsed : undefined;
  } catch {
    answer = undefined;
  }
  if (code === 3) {
    if (answer === undefined) throw new Error(failureMessage);
    const detail = answer.errors
      .map((error) => `${error.id}: ${error.message}`)
      .join("; ");
    throw new Error(`${source.name}: ${detail}`);
  }
  if (proc.signalCode !== null || code !== 0) {
    throw new Error(failureMessage);
  }
  if (answer === undefined) {
    throw new Error(
      `${source.name}: the answer of the child process cannot be read`,
    );
  }
  if (answer.results.length !== rows.length) {
    throw new Error(
      `${source.name}: expected ${rows.length} results, got ${answer.results.length}`,
    );
  }
  return answer.results;
}
