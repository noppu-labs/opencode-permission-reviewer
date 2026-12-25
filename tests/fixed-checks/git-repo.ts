import { join, resolve } from "node:path";

export const REPO = resolve(import.meta.dir, "../..");
export const VERSIONS_DIR = join(REPO, "benchmarks/fixed-checks/.versions");

export const GIT_IDENTITY = [
  "-c",
  "user.name=Benchmark Fixture",
  "-c",
  "user.email=benchmark@example.invalid",
  "-c",
  "user.useConfigOnly=true",
] as const;

function gitEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: "/pretend/home",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return env;
}

export function gitIn(repoDir: string, args: readonly string[]): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: repoDir,
    env: gitEnv(),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`,
    );
  }
  return result.stdout.toString().trim();
}

export function gitCommit(
  repoDir: string,
  message: string,
  paths: readonly string[],
): string {
  gitIn(repoDir, [...GIT_IDENTITY, "add", ...paths]);
  gitIn(repoDir, [
    ...GIT_IDENTITY,
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    message,
  ]);
  return gitIn(repoDir, ["rev-parse", "HEAD"]);
}
export function gitCloneLocal(source: string, target: string): void {
  const result = Bun.spawnSync(
    ["git", "clone", "--local", "--no-hardlinks", "--quiet", source, target],
    {
      env: gitEnv(),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (result.exitCode !== 0) {
    throw new Error(`git clone failed: ${result.stderr.toString().trim()}`);
  }
}
