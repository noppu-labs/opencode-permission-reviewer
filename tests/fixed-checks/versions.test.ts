import { afterAll, beforeAll, expect, test } from "bun:test";
import { access, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkCommand } from "../../benchmarks/fixed-checks/lib/core.ts";
import {
  openVersion,
  PRETEND_HOME,
} from "../../benchmarks/fixed-checks/lib/open-version.ts";
import { answerRows } from "../../benchmarks/fixed-checks/lib/run-version.ts";
import {
  runVersion,
  unpackVersion,
} from "../../benchmarks/fixed-checks/lib/versions.ts";
import { restorePretendHome, setUpPretendHome } from "./pretend-home.ts";

const REPO = resolve(import.meta.dir, "../..");
const VERSIONS_DIR = join(REPO, "benchmarks/fixed-checks/.versions");
const GIT_IDENTITY = [
  "-c",
  "user.name=Benchmark Fixture",
  "-c",
  "user.email=benchmark@example.invalid",
  "-c",
  "user.useConfigOnly=true",
] as const;

beforeAll(() => setUpPretendHome());
afterAll(() => restorePretendHome());

function gitEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: PRETEND_HOME,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return env;
}

function gitIn(repoDir: string, args: readonly string[]): string {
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

async function makeThrowingVersion(
  marker: string,
): Promise<{ root: string; cleanup: () => Promise<void> }> {
  await mkdir(VERSIONS_DIR, { recursive: true });
  const root = await mkdtemp(join(VERSIONS_DIR, "throw-"));
  try {
    await cp(join(REPO, "src"), join(root, "src"), { recursive: true });
    await cp(join(REPO, "package.json"), join(root, "package.json"));
    const engine = `export async function evaluateReview(request: { metadata: { command?: unknown } }) {
  if (request.metadata.command === ${JSON.stringify(marker)}) {
    throw new TypeError("failed " + JSON.stringify(request.metadata.command));
  }
  if (request.metadata.command === "OWN_ERROR_ROW") {
    return { kind: "escalate", reason: "stub ask", decisionSource: "deterministic-policy" };
  }
  return { kind: "deny", reason: "stub", decisionSource: "emergency-brake" };
}
`;
    await writeFile(
      join(root, "src/modules/review/services/review-engine.ts"),
      engine,
    );
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  return {
    root,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

test("runVersion on the working copy matches checkCommand for three commands", async () => {
  const version = await openVersion(REPO);
  const rows = [
    { id: "status", command: "git status --short" },
    { id: "disk", command: "mkfs.ext4 /dev/sda" },
    { id: "system", command: "rm -rf /" },
  ];
  const expected = [];
  for (const row of rows) {
    expected.push(
      await checkCommand(version, "defaults", { command: row.command }),
    );
  }
  expect(
    await runVersion({ root: REPO, name: "working copy" }, "defaults", rows),
  ).toEqual(expected);
});

test("runVersion ignores OPENCODE_CONFIG and XDG_CONFIG_HOME from the parent", async () => {
  const temp = await mkdtemp(join(tmpdir(), "fixed-checks-env-"));
  const savedConfig = process.env.OPENCODE_CONFIG;
  const savedXdg = process.env.XDG_CONFIG_HOME;
  const source = { root: REPO, name: "working copy" };
  const rows = [{ id: "env", command: `touch ${join(temp, "opencode/a")}` }];
  try {
    expect(await runVersion(source, "defaults", rows)).toEqual([
      { outcome: "left-to-reviewer", checks: [] },
    ]);
    process.env.OPENCODE_CONFIG = join(temp, "opencode.jsonc");
    process.env.XDG_CONFIG_HOME = temp;
    expect(await runVersion(source, "defaults", rows)).toEqual([
      { outcome: "left-to-reviewer", checks: [] },
    ]);
  } finally {
    if (savedConfig === undefined) delete process.env.OPENCODE_CONFIG;
    else process.env.OPENCODE_CONFIG = savedConfig;
    if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = savedXdg;
    await rm(temp, { recursive: true, force: true });
  }
});

test("runVersion does not load a .env from its working directory", async () => {
  const tempRepo = await mkdtemp(join(tmpdir(), "fixed-checks-repo-"));
  const leakDir = await mkdtemp(join(tmpdir(), "fixed-checks-leak-"));
  try {
    await cp(
      join(REPO, "benchmarks/fixed-checks/lib"),
      join(tempRepo, "benchmarks/fixed-checks/lib"),
      { recursive: true },
    );
    await cp(join(REPO, "package.json"), join(tempRepo, "package.json"));
    await mkdir(join(leakDir, "opencode"));
    await writeFile(join(tempRepo, ".env"), `XDG_CONFIG_HOME=${leakDir}\n`);
    const tempVersions: typeof import("../../benchmarks/fixed-checks/lib/versions.ts") =
      await import(
        pathToFileURL(join(tempRepo, "benchmarks/fixed-checks/lib/versions.ts"))
          .href
      );
    const command = `touch ${join(leakDir, "opencode/a")}`;
    expect(
      await tempVersions.runVersion(
        { root: REPO, name: "working copy" },
        "defaults",
        [{ id: "env-file", command }],
      ),
    ).toEqual([{ outcome: "left-to-reviewer", checks: [] }]);
  } finally {
    await rm(tempRepo, { recursive: true, force: true });
    await rm(leakDir, { recursive: true, force: true });
  }
});

test("unpackVersion HEAD gives a folder with src/index.ts and is reused", async () => {
  const first = await unpackVersion("HEAD");
  await access(join(first.root, "src/index.ts"));
  expect(await unpackVersion("HEAD")).toEqual(first);
});

test("unpackVersion names the working copy and HEAD", async () => {
  expect(await unpackVersion(".")).toEqual({
    root: REPO,
    name: "working copy",
  });
  const head = await unpackVersion("HEAD");
  const short = head.name.replace(/^HEAD /, "");
  expect(head.name).toBe(`HEAD ${short}`);
  expect(short).toMatch(/^[0-9a-f]{7,}$/);
});

test("unpackVersion names a small repository's tag, branch and full commit", async () => {
  const repoDir = await mkdtemp(join(tmpdir(), "fixed-checks-repo-"));
  const savedGitDir = process.env.GIT_DIR;
  let commit: string | undefined;
  try {
    await mkdir(join(repoDir, "src"));
    await writeFile(
      join(repoDir, "src/index.ts"),
      "export const fixture = 1;\n",
    );
    await writeFile(
      join(repoDir, "package.json"),
      '{"name":"fixture","version":"1.0.0"}\n',
    );
    gitIn(repoDir, ["init", "-b", "main"]);
    gitIn(repoDir, [...GIT_IDENTITY, "add", "src", "package.json"]);
    gitIn(repoDir, [
      ...GIT_IDENTITY,
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      "fixture",
    ]);
    gitIn(repoDir, [
      ...GIT_IDENTITY,
      "-c",
      "tag.gpgsign=false",
      "tag",
      "-a",
      "v1.0.0",
      "-m",
      "v1.0.0",
    ]);
    commit = gitIn(repoDir, ["rev-parse", "HEAD"]);
    const short = gitIn(repoDir, ["rev-parse", "--short", "HEAD"]);
    const expectedRoot = join(VERSIONS_DIR, commit);
    process.env.GIT_DIR = join(repoDir, "missing-git-dir");
    expect(await unpackVersion("v1.0.0", repoDir)).toEqual({
      root: expectedRoot,
      name: "v1.0.0",
    });
    expect(await unpackVersion("main", repoDir)).toEqual({
      root: expectedRoot,
      name: `main ${short}`,
    });
    expect(await unpackVersion(commit, repoDir)).toEqual({
      root: expectedRoot,
      name: short,
    });
    expect(await unpackVersion(short, repoDir)).toEqual({
      root: expectedRoot,
      name: short,
    });
    await access(join(expectedRoot, "src/index.ts"));
  } finally {
    if (savedGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = savedGitDir;
    if (commit !== undefined) {
      await rm(join(VERSIONS_DIR, commit), { recursive: true, force: true });
    }
    await rm(repoDir, { recursive: true, force: true });
  }
});

test("answerRows gives the same results as runVersion and lists throwing row ids", async () => {
  const rows = [
    { id: "one", command: "git status --short" },
    { id: "two", command: "rm -rf /" },
  ];
  const fromChild = await answerRows(REPO, "defaults", rows);
  expect(fromChild.errors).toEqual([]);
  expect(fromChild.results).toEqual(
    await runVersion({ root: REPO, name: "working copy" }, "defaults", rows),
  );

  const marker = 'THROW_MARKER_NEVER_PRINTED\n"quoted"';
  const temp = await makeThrowingVersion(marker);
  try {
    const badRows = [
      { id: "ok-row", command: "git status --short" },
      { id: "bad-row", command: marker },
      { id: "own-row", command: "OWN_ERROR_ROW" },
    ];
    const bad = await answerRows(temp.root, "defaults", badRows);
    expect(bad.errors.map((error) => error.id)).toEqual(["bad-row", "own-row"]);
    expect(bad.errors[0]?.message).toBe("TypeError in a check");
    expect(bad.errors[0]?.message).not.toContain("THROW_MARKER_NEVER_PRINTED");
    expect(bad.errors[1]?.message).toBe("a stop without a name");
    expect(bad.results).toHaveLength(1);

    await expect(
      runVersion({ root: temp.root, name: "throwing" }, "defaults", badRows),
    ).rejects.toThrow(/bad-row/);
    try {
      await runVersion(
        { root: temp.root, name: "throwing" },
        "defaults",
        badRows,
      );
      throw new Error("expected runVersion to reject");
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      expect(text).toContain("bad-row");
      expect(text).toContain("own-row");
      expect(text).toContain("TypeError in a check");
      expect(text).toContain("a stop without a name");
      expect(text).not.toContain("THROW_MARKER_NEVER_PRINTED");
    }
  } finally {
    await temp.cleanup();
  }
});

test("answerRows rejects an existing pretend home", async () => {
  const tempHome = await mkdtemp(join(tmpdir(), "fixed-checks-home-"));
  try {
    const { assertPretendHome } = await import(
      "../../benchmarks/fixed-checks/lib/run-version.ts"
    );
    expect(() => assertPretendHome(tempHome)).toThrow(
      `${tempHome} exists on this machine`,
    );
  } finally {
    await rm(tempHome, { recursive: true, force: true });
  }
});

test("unpackVersion rejects an unknown ref with the ref in the text", async () => {
  await expect(unpackVersion("no-such-ref")).rejects.toThrow("no-such-ref");
});

test("a version with an empty src rejects with is missing in this version", async () => {
  const temp = await mkdtemp(join(tmpdir(), "fixed-checks-empty-"));
  try {
    await mkdir(join(temp, "src"));
    const rows = [{ id: "x", command: "git status --short" }];
    await expect(answerRows(temp, "defaults", rows)).rejects.toThrow(
      "is missing in this version",
    );
    await expect(
      runVersion({ root: temp, name: "empty" }, "defaults", rows),
    ).rejects.toThrow("is missing in this version");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
