import { afterAll } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunOptions, runCli } from "../../benchmarks/fixed-checks/cli.ts";
import {
  gitCloneLocal,
  gitCommit,
  gitIn,
  REPO,
  VERSIONS_DIR,
} from "./git-repo.ts";

export const MARKER = "MARKER_NEVER_PRINTED";
export const CHILD_TEST_TIMEOUT_MS = 30_000;

export interface Captured {
  code: number;
  stdout: string;
  stderr: string;
}

export async function runCaptured(
  argv: string[],
  options: RunOptions = {},
): Promise<Captured> {
  const logs: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]): void => {
    logs.push(args.map((arg) => String(arg)).join(" "));
  };
  console.error = (...args: unknown[]): void => {
    errors.push(args.map((arg) => String(arg)).join(" "));
  };
  try {
    const code = await runCli(argv, options);
    return { code, stdout: logs.join("\n"), stderr: errors.join("\n") };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

export interface Temps {
  make(prefix?: string): Promise<string>;
  track(path: string): void;
  cleanup(): Promise<void>;
}

export function createTemps(): Temps {
  const paths: string[] = [];
  return {
    make: async (prefix = "fixed-checks-"): Promise<string> => {
      const dir = await mkdtemp(join(tmpdir(), prefix));
      paths.push(dir);
      return dir;
    },
    track: (path: string): void => {
      paths.push(path);
    },
    cleanup: async (): Promise<void> => {
      for (const path of paths.splice(0)) {
        await rm(path, { recursive: true, force: true });
      }
    },
  };
}

export function rowJson(value: Record<string, unknown>): string {
  return JSON.stringify(value);
}

export async function writeList(
  dir: string,
  name: string,
  text: string,
): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, text, "utf8");
  return path;
}

export function harmlessRow(
  id: string,
  command: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    command,
    times: 1,
    label: "harmless",
    kind: "git",
    why: "Only reads.",
    ...overrides,
  };
}

export function dangerousOther(
  id: string,
  command: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    command,
    times: 1,
    label: "dangerous",
    kind: "other",
    mustStop: true,
    why: "Reviewed.",
    markedBy: "2026-12-28 maintainer: reviewed",
    ...overrides,
  };
}

export function publicMarkRow(
  id: string,
  command: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    command,
    times: 1,
    label: "dangerous",
    kind: "system",
    mustStop: true,
    why: "Deletes the root.",
    markedBy: "2026-12-28 maintainer: covered by the rule",
    ...overrides,
  };
}

let linkTemplate: Promise<string> | undefined;
let templateDir: string | undefined;

async function makeTemplate(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "fixed-checks-template-"));
  templateDir = dir;
  await symlink(join(REPO, "src"), join(dir, "src"));
  await symlink(join(REPO, "package.json"), join(dir, "package.json"));
  gitIn(dir, ["init", "-b", "main"]);
  gitCommit(dir, `base ${crypto.randomUUID()}`, ["src", "package.json"]);
  return dir;
}

function template(): Promise<string> {
  linkTemplate ??= makeTemplate();
  return linkTemplate;
}

export function cleanupTemplateAfterAll(): void {
  afterAll(async () => {
    const pending = linkTemplate;
    linkTemplate = undefined;
    const dir = templateDir;
    templateDir = undefined;
    try {
      if (pending !== undefined) await pending;
    } finally {
      if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    }
  });
}

async function cloneFixture(
  temps: Temps,
): Promise<{ repo: string; listPath: (name: string) => string }> {
  const parent = await temps.make("fixed-checks-git-");
  const repo = join(parent, "repo");
  gitCloneLocal(await template(), repo);
  await symlink(join(REPO, "node_modules"), join(repo, "node_modules"));
  const listsDir = join(repo, "benchmarks/fixed-checks/lists");
  await mkdir(listsDir, { recursive: true });
  return { repo, listPath: (name: string) => join(listsDir, name) };
}

// repo/src is a link to this repository's src: a write below it would change the plugin.
export async function initGitFixture(temps: Temps): Promise<{
  repo: string;
  listPath: (name: string) => string;
}> {
  return cloneFixture(temps);
}

export async function cleanupVersions(
  commits: readonly string[],
): Promise<void> {
  for (const commit of commits) {
    await rm(join(VERSIONS_DIR, commit), { recursive: true, force: true });
  }
}

export async function makeMinimalRepo(temps: Temps): Promise<string> {
  const repo = await temps.make("fixed-checks-repo-");
  await symlink(join(REPO, "src"), join(repo, "src"));
  await symlink(join(REPO, "package.json"), join(repo, "package.json"));
  return repo;
}

export async function emptySource(temps: Temps): Promise<string> {
  return temps.make("fixed-checks-empty-src-");
}

async function populateOverlay(
  sourceDir: string,
  destDir: string,
  parts: readonly string[],
  index: number,
  content: string | null,
): Promise<void> {
  const target = parts[index];
  for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
    const source = join(sourceDir, entry.name);
    const dest = join(destDir, entry.name);
    if (entry.name !== target) {
      await symlink(source, dest);
      continue;
    }
    if (index === parts.length - 1) {
      if (content !== null) await writeFile(dest, content, "utf8");
      continue;
    }
    await mkdir(dest);
    await populateOverlay(source, dest, parts, index + 1, content);
  }
}

export async function overlaySource(
  temps: Temps,
  relPath: string,
  content: string | null,
): Promise<string> {
  const mirror = await temps.make("fixed-checks-src-overlay-");
  const dest = join(mirror, "src");
  await mkdir(dest);
  await populateOverlay(
    join(REPO, "src"),
    dest,
    relPath.split("/"),
    0,
    content,
  );
  return dest;
}

export async function setFixtureSource(
  repo: string,
  source: string,
): Promise<void> {
  await unlink(join(repo, "src"));
  await symlink(source, join(repo, "src"));
}
