export interface GitOutput {
  /** `null` when a signal ended git. */
  code: number | null;
  stdout: string;
  stderr: string;
}

export function gitRaw(repoDir: string, args: readonly string[]): GitOutput {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  const result = Bun.spawnSync(["git", ...args], {
    cwd: repoDir,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

export function git(repoDir: string, args: readonly string[]): string {
  const result = gitRaw(repoDir, args);
  if (result.code !== 0) {
    throw new Error(result.stderr.trim());
  }
  return result.stdout.trim();
}
