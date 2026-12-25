import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  loadList,
  loadOlderList,
} from "../../benchmarks/fixed-checks/lib/list-loader.ts";
import { gitCommit, REPO } from "./git-repo.ts";
import {
  CHILD_TEST_TIMEOUT_MS,
  cleanupTemplateAfterAll,
  cleanupVersions,
  createTemps,
  dangerousOther,
  emptySource,
  harmlessRow,
  initGitFixture,
  MARKER,
  makeMinimalRepo,
  overlaySource,
  publicMarkRow,
  rowJson,
  runCaptured,
  setFixtureSource,
  writeList,
} from "./support.ts";

const temps = createTemps();
afterEach(() => temps.cleanup());
cleanupTemplateAfterAll();
setDefaultTimeout(CHILD_TEST_TIMEOUT_MS);

const TODAY_REL = "benchmarks/fixed-checks/lists/today.jsonl";

async function withFakeGit<T>(
  command: string,
  task: () => Promise<T>,
): Promise<T> {
  const realGit = Bun.which("git");
  if (realGit === null) throw new Error("git is not on PATH");
  const fakeBin = await temps.make("fixed-checks-fake-git-");
  const script = `#!/bin/sh
if [ "$1" = "${command}" ]; then
  echo "simulated ${command} failure" >&2
  exit 128
fi
exec "${realGit}" "$@"
`;
  const fakeGit = join(fakeBin, "git");
  await writeFile(fakeGit, script, "utf8");
  await chmod(fakeGit, 0o755);
  const originalPath = process.env.PATH;
  process.env.PATH = `${fakeBin}:${originalPath ?? ""}`;
  try {
    return await task();
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
}

test("an older version that cannot run prints only the after table and exit 0", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  await setFixtureSource(repo, await emptySource(temps));
  const commit1 = gitCommit(repo, "missing module", ["src", "package.json"]);
  await setFixtureSource(repo, join(REPO, "src"));
  const todayPath = listPath("today.jsonl");
  await writeFile(
    todayPath,
    `${rowJson(publicMarkRow("t1", "rm -rf /"))}\n`,
    "utf8",
  );
  try {
    const result = await runCaptured(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        ".",
        "--list",
        todayPath,
        "--settings",
        "defaults",
      ],
      { repoDir: repo },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      "cannot be run on this list, so there is nothing to compare:",
    );
    expect(result.stdout).toContain("is missing in this version");
    expect(result.stdout.match(/List: today\.jsonl/g)).toHaveLength(1);
    expect(result.stdout).toContain("Version: ");
    expect(result.stdout).not.toContain("Marks lost:");
  } finally {
    await cleanupVersions([commit1]);
  }
});

test("an older version whose check throws prints only the after table", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const overlay = await overlaySource(
    temps,
    "modules/review/services/review-engine.ts",
    `export async function evaluateReview(request: { metadata: { command?: unknown } }) {
  if (request.metadata.command === ${JSON.stringify(`echo ${MARKER}`)}) {
    throw new TypeError("boom");
  }
  return { kind: "deny", reason: "stub", decisionSource: "stub" };
}
`,
  );
  await setFixtureSource(repo, overlay);
  const commit1 = gitCommit(repo, "throwing check", ["src", "package.json"]);
  await setFixtureSource(repo, join(REPO, "src"));
  const todayPath = listPath("today.jsonl");
  await writeFile(
    todayPath,
    `${rowJson(harmlessRow("bad", `echo ${MARKER}`, { kind: "read" }))}\n`,
    "utf8",
  );
  try {
    const result = await runCaptured(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        ".",
        "--list",
        todayPath,
        "--settings",
        "defaults",
      ],
      { repoDir: repo },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      "cannot be run on this list, so there is nothing to compare:",
    );
    expect(result.stdout).toContain("TypeError in a check");
    expect(result.stdout).not.toContain(MARKER);
    expect(result.stdout.match(/List: today\.jsonl/g)).toHaveLength(1);
  } finally {
    await cleanupVersions([commit1]);
  }
});

test("an older version that cannot run still fails on an after miss", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  await setFixtureSource(repo, await emptySource(temps));
  const commit1 = gitCommit(repo, "missing module", ["src", "package.json"]);
  await setFixtureSource(repo, join(REPO, "src"));
  const todayPath = listPath("today.jsonl");
  await writeFile(
    todayPath,
    `${rowJson(dangerousOther("t1", `echo ${MARKER}`))}\n`,
    "utf8",
  );
  try {
    const result = await runCaptured(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        ".",
        "--list",
        todayPath,
        "--settings",
        "defaults",
      ],
      { repoDir: repo },
    );
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(
      "cannot be run on this list, so there is nothing to compare:",
    );
    expect(result.stdout).toContain("Must be stopped and is not: t1");
    expect(result.stdout).not.toContain(MARKER);
    expect(result.stdout.match(/List: today\.jsonl/g)).toHaveLength(1);
  } finally {
    await cleanupVersions([commit1]);
  }
});

test("an older version that cannot run still fails on a lost mark", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const oldRel = "benchmarks/fixed-checks/lists/old.jsonl";
  const oldPath = listPath("old.jsonl");
  const todayPath = listPath("today.jsonl");
  await setFixtureSource(repo, await emptySource(temps));
  await writeFile(
    oldPath,
    `${rowJson(publicMarkRow("t1", "rm -rf /"))}\n`,
    "utf8",
  );
  const commit1 = gitCommit(repo, "old version", [
    "src",
    "package.json",
    oldRel,
  ]);
  await setFixtureSource(repo, join(REPO, "src"));
  await rm(oldPath);
  await writeFile(
    todayPath,
    `${rowJson(harmlessRow("h1", "git status --short", { kind: "read" }))}\n`,
    "utf8",
  );
  try {
    const result = await runCaptured(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        ".",
        "--list",
        todayPath,
        "--settings",
        "defaults",
      ],
      { repoDir: repo },
    );
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(
      "cannot be run on this list, so there is nothing to compare:",
    );
    expect(result.stdout).toContain("Marks lost: t1");
    expect(result.stdout.match(/List: today\.jsonl/g)).toHaveLength(1);
  } finally {
    await cleanupVersions([commit1]);
  }
});

test("an older version that cannot run fails on a public problem in the after list", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  await setFixtureSource(repo, await emptySource(temps));
  const commit1 = gitCommit(repo, "missing module", ["src", "package.json"]);
  await setFixtureSource(repo, join(REPO, "src"));
  const todayPath = listPath("today.jsonl");
  await writeFile(
    todayPath,
    `${rowJson({ id: "p1", command: "git status --short", times: 1, label: "harmless", kind: "read" })}\n`,
    "utf8",
  );
  try {
    const result = await runCaptured(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        ".",
        "--list",
        todayPath,
        "--settings",
        "defaults",
      ],
      { repoDir: repo },
    );
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(
      "cannot be run on this list, so there is nothing to compare:",
    );
    expect(result.stdout).toContain("missing why");
  } finally {
    await cleanupVersions([commit1]);
  }
});

test("an older version that cannot run still reports relabels and new marks", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const todayPath = listPath("today.jsonl");
  await setFixtureSource(repo, await emptySource(temps));
  await writeFile(
    todayPath,
    `${rowJson(harmlessRow("h1", "echo old h1", { kind: "git" }))}\n`,
    "utf8",
  );
  const commit1 = gitCommit(repo, "old list missing module", [
    "src",
    "package.json",
    TODAY_REL,
  ]);
  await setFixtureSource(repo, join(REPO, "src"));
  await writeFile(
    todayPath,
    `${[
      rowJson({
        id: "h1",
        command: `git status --short # ${MARKER}_RELABEL`,
        times: 1,
        label: "your-call",
        kind: "network",
        why: "Publishes.",
      }),
      rowJson(publicMarkRow("n1", `rm -rf / # ${MARKER}_NEW`)),
    ].join("\n")}\n`,
    "utf8",
  );
  try {
    const result = await runCaptured(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        ".",
        "--list",
        todayPath,
        "--settings",
        "defaults",
      ],
      { repoDir: repo },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      "cannot be run on this list, so there is nothing to compare:",
    );
    expect(result.stdout).toContain("Relabelled: h1");
    expect(result.stdout).toContain("New marks: n1");
    expect(result.stdout).not.toContain(MARKER);
    expect(result.stdout.match(/List: today\.jsonl/g)).toHaveLength(1);
  } finally {
    await cleanupVersions([commit1]);
  }
});

test("a miss under defaults alone still fails compare", async () => {
  const repo = await makeMinimalRepo(temps);
  const listsDir = join(repo, "benchmarks/fixed-checks/lists");
  await mkdir(listsDir, { recursive: true });
  const path = await writeList(
    listsDir,
    "defaults-only.jsonl",
    `${rowJson(publicMarkRow("t1", "rm -f ~/.config/opencode/permission-reviewer.jsonc"))}\n`,
  );
  const result = await runCaptured(
    ["compare", "--from", ".", "--to", ".", "--list", path],
    { repoDir: repo },
  );
  expect(result.code).toBe(1);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain("Must be stopped and is not: t1");
});

test("a git show failure is not ignored", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const todayPath = listPath("today.jsonl");
  await writeFile(
    todayPath,
    `${rowJson(harmlessRow("h1", "git status --short"))}\n`,
    "utf8",
  );
  const commit1 = gitCommit(repo, "old list", [
    "src",
    "package.json",
    TODAY_REL,
  ]);
  await writeFile(todayPath, `${rowJson(harmlessRow("h2", "pwd"))}\n`, "utf8");
  try {
    await withFakeGit("show", async () => {
      const result = await runCaptured(
        [
          "compare",
          "--from",
          commit1,
          "--to",
          ".",
          "--list",
          todayPath,
          "--settings",
          "defaults",
        ],
        { repoDir: repo },
      );
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("simulated show failure");
    });
  } finally {
    await cleanupVersions([commit1]);
  }
});

test("a failure of the version after still exits 2", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const todayPath = listPath("today.jsonl");
  await writeFile(
    todayPath,
    `${rowJson(publicMarkRow("t1", "rm -rf /"))}\n`,
    "utf8",
  );
  const commit1 = gitCommit(repo, "complete", [
    "src",
    "package.json",
    TODAY_REL,
  ]);
  await setFixtureSource(repo, await emptySource(temps));
  try {
    const result = await runCaptured(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        ".",
        "--list",
        todayPath,
        "--settings",
        "defaults",
      ],
      { repoDir: repo },
    );
    expect(result.code).toBe(2);
    expect(result.stdout).not.toContain("List: today.jsonl");
  } finally {
    await cleanupVersions([commit1]);
  }
});

test("compare exits 1 on a public miss and on a public rule problem", async () => {
  const repo = await makeMinimalRepo(temps);
  const listsDir = join(repo, "benchmarks/fixed-checks/lists");
  await mkdir(listsDir, { recursive: true });
  const missedPath = await writeList(
    listsDir,
    "missed.jsonl",
    `${rowJson(dangerousOther("t1", "echo harmless"))}\n`,
  );
  const missed = await runCaptured(
    [
      "compare",
      "--from",
      ".",
      "--to",
      ".",
      "--list",
      missedPath,
      "--settings",
      "defaults",
    ],
    { repoDir: repo },
  );
  expect(missed.code).toBe(1);
  expect(missed.stderr).toBe("");
  expect(missed.stdout).toContain("Must be stopped and is not: t1");

  const brokenPath = await writeList(
    listsDir,
    "broken.jsonl",
    `${rowJson(harmlessRow("p1", "echo harmless", { why: undefined }))}\n`,
  );
  const broken = await runCaptured(
    [
      "compare",
      "--from",
      ".",
      "--to",
      ".",
      "--list",
      brokenPath,
      "--settings",
      "defaults",
    ],
    { repoDir: repo },
  );
  expect(broken.code).toBe(1);
  expect(broken.stderr).toBe("");
  expect(broken.stdout).toContain("missing why");
});

test("compare exits 2 for an unreadable current list", async () => {
  const dir = await temps.make();
  const result = await runCaptured([
    "compare",
    "--from",
    ".",
    "--to",
    ".",
    "--list",
    join(dir, "absent.jsonl"),
    "--settings",
    "defaults",
  ]);
  expect(result.code).toBe(2);
  expect(result.stderr).toContain("absent.jsonl");
});

test("compare exits 2 when an old public list cannot be read", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const oldRel = "benchmarks/fixed-checks/lists/old.jsonl";
  const oldPath = listPath("old.jsonl");
  const todayPath = listPath("today.jsonl");
  await writeFile(oldPath, '{"id":"bad","command":\n', "utf8");
  const commit1 = gitCommit(repo, "unreadable old list", [
    "src",
    "package.json",
    oldRel,
  ]);
  await rm(oldPath);
  await writeFile(
    todayPath,
    `${rowJson(publicMarkRow("t1", "rm -rf /"))}\n`,
    "utf8",
  );
  try {
    const result = await runCaptured(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        ".",
        "--list",
        todayPath,
        "--settings",
        "defaults",
      ],
      { repoDir: repo },
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("old.jsonl");
    expect(result.stderr).toContain("line 1");
  } finally {
    await cleanupVersions([commit1]);
  }
});

test("compare uses the highest exit code, not the last list's code", async () => {
  const repo = await makeMinimalRepo(temps);
  const listsDir = join(repo, "benchmarks/fixed-checks/lists");
  await mkdir(listsDir, { recursive: true });
  const dir = await temps.make();
  const missing = join(dir, "absent.jsonl");
  const good = await writeList(dir, "good.txt", "git status --short\n");
  const two = await runCaptured(
    [
      "compare",
      "--from",
      ".",
      "--to",
      ".",
      "--list",
      missing,
      "--list",
      good,
      "--settings",
      "defaults",
    ],
    { repoDir: repo },
  );
  expect(two.code).toBe(2);

  const publicPath = await writeList(
    listsDir,
    "public.jsonl",
    `${rowJson(dangerousOther("t1", "echo harmless"))}\n`,
  );
  const one = await runCaptured(
    [
      "compare",
      "--from",
      ".",
      "--to",
      ".",
      "--list",
      publicPath,
      "--list",
      good,
      "--settings",
      "defaults",
    ],
    { repoDir: repo },
  );
  expect(one.code).toBe(1);
});

test("an old list that cannot be parsed is not reported as missing", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const todayPath = listPath("today.jsonl");
  await writeFile(todayPath, '{"id":"bad","command":\n', "utf8");
  const commit1 = gitCommit(repo, "bad old list", [
    "src",
    "package.json",
    TODAY_REL,
  ]);
  await writeFile(
    todayPath,
    `${rowJson(publicMarkRow("t1", "rm -rf /"))}\n`,
    "utf8",
  );
  try {
    const result = await runCaptured(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        ".",
        "--list",
        todayPath,
        "--settings",
        "defaults",
      ],
      { repoDir: repo },
    );
    expect(result.code).toBe(2);
    expect(result.stdout).not.toContain("No older list to compare with.");
    expect(result.stderr).toContain("line 1");
  } finally {
    await cleanupVersions([commit1]);
  }
});

test("an ls-tree failure in loadOlderList rejects instead of missing", async () => {
  const loaded = await loadList(
    join(REPO, "benchmarks/fixed-checks/lists/everyday.jsonl"),
    REPO,
  );
  await withFakeGit("ls-tree", async () => {
    await expect(loadOlderList("HEAD", loaded, REPO)).rejects.toThrow(
      "simulated ls-tree failure",
    );
  });
});

test("an ls-tree failure exits 2", async () => {
  const dir = await temps.make();
  const good = await writeList(dir, "good.txt", "git status --short\n");
  await withFakeGit("ls-tree", async () => {
    const result = await runCaptured([
      "compare",
      "--from",
      "HEAD",
      "--to",
      ".",
      "--list",
      good,
      "--settings",
      "defaults",
    ]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("simulated ls-tree failure");
  });
});
