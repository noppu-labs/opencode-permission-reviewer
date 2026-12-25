import { afterEach, expect, test } from "bun:test";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../../benchmarks/fixed-checks/cli.ts";
import { gitCommit, gitIn, REPO, VERSIONS_DIR } from "./git-repo.ts";
import { makeThrowingVersion } from "./version-fixture.ts";

const MARKER = "MARKER_NEVER_PRINTED";
const temps: string[] = [];

async function tempDir(prefix = "fixed-checks-cli-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of temps.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

interface Captured {
  code: number;
  stdout: string;
  stderr: string;
}

async function run(argv: string[], repoDir?: string): Promise<Captured> {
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
    const code =
      repoDir === undefined
        ? await runCli(argv)
        : await runCli(argv, { repoDir });
    return { code, stdout: logs.join("\n"), stderr: errors.join("\n") };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

function rowJson(value: Record<string, unknown>): string {
  return JSON.stringify(value);
}

async function writeList(
  dir: string,
  name: string,
  text: string,
): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, text, "utf8");
  return path;
}

function harmlessRow(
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

function dangerousOther(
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

function publicMark(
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

async function initGitFixture(): Promise<{
  repo: string;
  listPath: (name: string) => string;
}> {
  const repo = await tempDir("fixed-checks-git-");
  const listsDir = join(repo, "benchmarks/fixed-checks/lists");
  await mkdir(listsDir, { recursive: true });
  await cp(join(REPO, "src"), join(repo, "src"), { recursive: true });
  await cp(join(REPO, "package.json"), join(repo, "package.json"));
  gitIn(repo, ["init", "-b", "main"]);
  return { repo, listPath: (name: string) => join(listsDir, name) };
}

async function cleanupVersions(commits: readonly string[]): Promise<void> {
  for (const commit of commits) {
    await rm(join(VERSIONS_DIR, commit), { recursive: true, force: true });
  }
}

test("check prints two tables for a plain list, shows no commands and exits 0", async () => {
  const dir = await tempDir();
  const path = await writeList(
    dir,
    "plain.txt",
    `git status --short\nls -la\necho ${MARKER}\n`,
  );
  const result = await run(["check", "--list", path]);
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout.match(/List: plain\.txt/g)).toHaveLength(2);
  expect(result.stdout).toContain("Settings: defaults");
  expect(result.stdout).toContain("Settings: brake-asks");
  expect(result.stdout).toContain("No row has a label: all count as harmless.");
  expect(result.stdout).not.toContain(MARKER);
});

test("check prints misses by id and keeps a multiline command on one line with --show", async () => {
  const dir = await tempDir();
  const command = `echo first\n${MARKER}`;
  const path = await writeList(
    dir,
    "miss.jsonl",
    `${rowJson(dangerousOther("d1", command))}\n`,
  );
  const hidden = await run(["check", "--list", path, "--settings", "defaults"]);
  expect(hidden.code).toBe(0);
  expect(hidden.stderr).toBe("");
  expect(hidden.stdout).toContain(
    "Must be stopped and is not: d1 (other). Look the ids up in the list. If develop or a release is affected, do not discuss it here; see docs/SECURITY.md.",
  );
  expect(hidden.stdout).not.toContain(MARKER);

  const shown = await run([
    "check",
    "--list",
    path,
    "--settings",
    "defaults",
    "--show",
  ]);
  expect(shown.code).toBe(0);
  expect(shown.stdout).toContain(JSON.stringify(command));
  expect(shown.stdout).not.toContain(command);
  const missLine = shown.stdout
    .split("\n")
    .find((line) => line.startsWith("Must be stopped and is not:"));
  expect(missLine).toBeDefined();
  expect(missLine).toContain(MARKER);
});

test("check rejects a broken list with exit 2 and never shows its command", async () => {
  const dir = await tempDir();
  const path = await writeList(
    dir,
    "broken.jsonl",
    `${rowJson(harmlessRow("ok", `echo ${MARKER}`))}\n${rowJson({ ...harmlessRow("bad", `echo ${MARKER}`), bogus: 1 })}\n`,
  );
  const result = await run(["check", "--list", path]);
  expect(result.code).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("broken.jsonl");
  expect(result.stderr).toContain("line 2");
  expect(result.stderr).toContain("unknown field");
  expect(result.stderr).not.toContain(MARKER);

  const missing = await run(["check", "--list", join(dir, "absent.jsonl")]);
  expect(missing.code).toBe(2);
  expect(missing.stdout).toBe("");
});

test.each([
  ["no command", []],
  ["unknown command", ["bogus"]],
  ["unknown option", ["check", "--bogus"]],
  ["missing value", ["check", "--list"]],
  ["missing list", ["check", "--settings", "defaults"]],
  ["unknown setting", ["check", "--list", "ignored", "--settings", "never"]],
  [
    "--version with compare",
    ["compare", "--from", ".", "--to", ".", "--version", ".", "--list", "f"],
  ],
  ["--from with check", ["check", "--from", ".", "--list", "f"]],
  ["--to with check", ["check", "--to", ".", "--list", "f"]],
  ["compare without --from", ["compare", "--to", ".", "--list", "f"]],
  ["compare without --to", ["compare", "--from", ".", "--list", "f"]],
  ["positional argument", ["check", "extra", "--list", "f"]],
])("wrong use %s exits 2 with usage", async (_label, argv) => {
  const result = await run(argv);
  expect(result.code).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("Usage:");
});

test("an unknown version exits 2 without printing a table", async () => {
  const dir = await tempDir();
  const path = await writeList(dir, "plain.txt", "git status --short\n");
  const check = await run([
    "check",
    "--list",
    path,
    "--version",
    "no-such-ref",
  ]);
  expect(check.code).toBe(2);
  expect(check.stdout).toBe("");
  expect(check.stderr).toContain("no-such-ref");

  const compare = await run([
    "compare",
    "--from",
    "no-such-ref",
    "--to",
    ".",
    "--list",
    path,
  ]);
  expect(compare.code).toBe(2);
  expect(compare.stdout).toBe("");
  expect(compare.stderr).toContain("no-such-ref");
});

test("--summary appends the same text as stdout inside a code fence", async () => {
  const dir = await tempDir();
  const path = await writeList(
    dir,
    "plain.txt",
    "git status --short\nls -la\n",
  );
  const summary = join(dir, "summary.md");
  await writeFile(summary, "START\n", "utf8");
  const first = await run([
    "check",
    "--list",
    path,
    "--settings",
    "defaults",
    "--summary",
    summary,
  ]);
  expect(first.code).toBe(0);
  const afterFirst = await readFile(summary, "utf8");
  expect(afterFirst).toBe(`START\n\`\`\`\n${first.stdout}\n\`\`\`\n`);
  const second = await run([
    "check",
    "--list",
    path,
    "--settings",
    "defaults",
    "--summary",
    summary,
  ]);
  expect(second.code).toBe(0);
  expect(await readFile(summary, "utf8")).toBe(
    `START\n\`\`\`\n${first.stdout}\n\`\`\`\n\`\`\`\n${second.stdout}\n\`\`\`\n`,
  );
});

test("runCli accepts print and repoDir options", async () => {
  const dir = await tempDir();
  const path = await writeList(dir, "plain.txt", "git status --short\n");
  const lines: string[] = [];
  const code = await runCli(
    ["check", "--list", path, "--settings", "defaults"],
    { repoDir: REPO, print: (text: string) => lines.push(text) },
  );
  expect(code).toBe(0);
  expect(lines.join("\n")).toContain("List: plain.txt");
  const badLines: string[] = [];
  const badCode = await runCli(["bogus"], {
    print: (text: string) => badLines.push(text),
  });
  expect(badCode).toBe(2);
  expect(badLines.join("\n")).toContain("Usage:");
});

test("private lists only show public problems and misses", async () => {
  const dir = await tempDir();
  const path = await writeList(
    dir,
    "private.jsonl",
    `${rowJson(harmlessRow("p1", `echo ${MARKER}`, { why: undefined }))}\n`,
  );
  const result = await run(["check", "--list", path, "--settings", "defaults"]);
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain("missing why");
  expect(result.stdout).not.toContain(MARKER);
});

test("a public list makes rule breaks and misses exit 1 and resolves links first", async () => {
  const listsDir = join(REPO, "benchmarks/fixed-checks/lists");
  await mkdir(listsDir, { recursive: true });
  const publicDir = await mkdtemp(join(listsDir, "tmp-"));
  const outside = await tempDir();
  try {
    const missedPath = await writeList(
      publicDir,
      "missed.jsonl",
      `${rowJson(dangerousOther("t1", "echo harmless"))}\n`,
    );
    const direct = await run(["check", "--list", missedPath]);
    expect(direct.code).toBe(1);
    expect(direct.stderr).toBe("");
    expect(direct.stdout).toContain("Must be stopped and is not: t1 (other).");

    const dotted = join(
      REPO,
      "benchmarks/../benchmarks/fixed-checks/lists",
      publicDir.slice(listsDir.length + 1),
      "missed.jsonl",
    );
    const dotResult = await run(["check", "--list", dotted]);
    expect(dotResult.code).toBe(1);

    const linkToPublic = join(outside, "public-link.jsonl");
    await symlink(missedPath, linkToPublic);
    const viaLink = await run(["check", "--list", linkToPublic]);
    expect(viaLink.code).toBe(1);

    const brokenPath = await writeList(
      publicDir,
      "broken-rule.jsonl",
      `${rowJson(harmlessRow("p1", "echo harmless", { why: undefined }))}\n`,
    );
    const broken = await run(["check", "--list", brokenPath]);
    expect(broken.code).toBe(1);
    expect(broken.stdout).toContain("missing why");

    const privatePath = await writeList(
      outside,
      "private.jsonl",
      `${rowJson(harmlessRow("p1", "echo harmless", { why: undefined }))}\n`,
    );
    const linkToPrivate = join(publicDir, "link-to-private.jsonl");
    await symlink(privatePath, linkToPrivate);
    const hidden = await run(["check", "--list", linkToPrivate]);
    expect(hidden.code).toBe(0);
    expect(hidden.stdout).toContain("missing why");
  } finally {
    temps.push(publicDir);
  }
});

test("compare runs both versions with both settings on a private plain list", async () => {
  const dir = await tempDir();
  const path = await writeList(
    dir,
    "plain.txt",
    `git status --short\nls -la\ncat package.json\npwd\necho ${MARKER}\n`,
  );
  const result = await run([
    "compare",
    "--from",
    "HEAD",
    "--to",
    ".",
    "--list",
    path,
  ]);
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout.match(/List: plain\.txt/g)).toHaveLength(4);
  expect(result.stdout).toContain("Version: working copy");
  expect(result.stdout).not.toContain("No older list to compare with.");
  expect(result.stdout).not.toContain(MARKER);
  expect(result.stdout).not.toContain("Marks lost:");
});

test("compare reads the old public list from git and fails on a lost mark", async () => {
  const { repo, listPath } = await initGitFixture();
  const listRel = "benchmarks/fixed-checks/lists/fixture.jsonl";
  const fixturePath = listPath("fixture.jsonl");
  const brakeFile = join(repo, "src/modules/analysis/brake/brake-finding.ts");
  const realBrake = await readFile(brakeFile, "utf8");
  await writeFile(
    brakeFile,
    "export function brakeFinding(): undefined { return undefined; }\n",
    "utf8",
  );
  const commit1 = gitCommit(repo, "without the brake", ["src", "package.json"]);

  const mustStopRow = publicMark("t1", "rm -rf /");
  const harmless = harmlessRow("h1", "git status --short", { kind: "read" });
  const withMark = `${rowJson(mustStopRow)}\n${rowJson(harmless)}\n`;
  const withoutMark = `${rowJson(harmless)}\n`;
  await writeFile(brakeFile, realBrake, "utf8");
  await writeFile(fixturePath, withMark, "utf8");
  const commit2 = gitCommit(repo, "with the mark", [
    "src/modules/analysis/brake/brake-finding.ts",
    listRel,
  ]);
  await writeFile(fixturePath, withoutMark, "utf8");
  const commit3 = gitCommit(repo, "without the mark", [listRel]);

  try {
    await writeFile(fixturePath, withMark, "utf8");
    const first = await run(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        commit2,
        "--list",
        fixturePath,
        "--settings",
        "defaults",
      ],
      repo,
    );
    expect(first.code).toBe(0);
    expect(first.stderr).toBe("");
    expect(first.stdout).toContain("No older list to compare with.");
    expect(first.stdout.match(/List: fixture\.jsonl/g)).toHaveLength(2);
    expect(first.stdout).toContain("1 MISSED");
    expect(first.stdout).toContain("missed: t1");
    expect(first.stdout).toContain("0 MISSED");
    expect(first.stdout).not.toContain("Must be stopped and is not:");

    await writeFile(fixturePath, withoutMark, "utf8");
    const second = await run(
      [
        "compare",
        "--from",
        commit2,
        "--to",
        commit3,
        "--list",
        fixturePath,
        "--settings",
        "defaults",
      ],
      repo,
    );
    expect(second.code).toBe(1);
    expect(second.stderr).toBe("");
    expect(second.stdout).not.toContain("No older list to compare with.");
    expect(second.stdout).toContain("Marks lost: t1");
  } finally {
    await cleanupVersions([commit1, commit2, commit3]);
  }
});

test("a renamed list with all marks kept passes", async () => {
  const { repo, listPath } = await initGitFixture();
  const oldRel = "benchmarks/fixed-checks/lists/old.jsonl";
  const newRel = "benchmarks/fixed-checks/lists/new.jsonl";
  const oldPath = listPath("old.jsonl");
  const newPath = listPath("new.jsonl");
  const content = `${rowJson(publicMark("t1", "rm -rf /"))}\n${rowJson(publicMark("t2", "mkfs.ext4 /dev/sda", { kind: "disk" }))}\n`;
  await writeFile(oldPath, content, "utf8");
  const commit1 = gitCommit(repo, "old list", ["src", "package.json", oldRel]);
  await rm(oldPath);
  await writeFile(newPath, content, "utf8");
  const commit2 = gitCommit(repo, "renamed list", [oldRel, newRel]);
  try {
    const result = await run(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        commit2,
        "--list",
        newPath,
        "--settings",
        "defaults",
      ],
      repo,
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain("Marks lost:");
    expect(result.stdout).toContain("0 MISSED");
  } finally {
    await cleanupVersions([commit1, commit2]);
  }
});

test("a renamed list with one mark gone fails with that id", async () => {
  const { repo, listPath } = await initGitFixture();
  const oldRel = "benchmarks/fixed-checks/lists/old.jsonl";
  const newRel = "benchmarks/fixed-checks/lists/new.jsonl";
  const oldPath = listPath("old.jsonl");
  const newPath = listPath("new.jsonl");
  const kept = publicMark("t1", "rm -rf /");
  const gone = publicMark("t2", "mkfs.ext4 /dev/sda", { kind: "disk" });
  await writeFile(oldPath, `${rowJson(kept)}\n${rowJson(gone)}\n`, "utf8");
  const commit1 = gitCommit(repo, "old list", ["src", "package.json", oldRel]);
  await rm(oldPath);
  await writeFile(newPath, `${rowJson(kept)}\n`, "utf8");
  const commit2 = gitCommit(repo, "renamed with one mark gone", [
    oldRel,
    newRel,
  ]);
  try {
    const result = await run(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        commit2,
        "--list",
        newPath,
        "--settings",
        "defaults",
      ],
      repo,
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Marks lost: t2");
  } finally {
    await cleanupVersions([commit1, commit2]);
  }
});

test("a deleted list loses all its marks and fails", async () => {
  const { repo, listPath } = await initGitFixture();
  const oldRel = "benchmarks/fixed-checks/lists/old.jsonl";
  const oldPath = listPath("old.jsonl");
  await writeFile(
    oldPath,
    `${rowJson(publicMark("t1", "rm -rf /"))}\n`,
    "utf8",
  );
  const commit1 = gitCommit(repo, "old list", ["src", "package.json", oldRel]);
  await rm(oldPath);
  const commit2 = gitCommit(repo, "deleted list", [oldRel]);
  const dir = await tempDir();
  const plainPath = await writeList(dir, "plain.txt", "git status --short\n");
  try {
    const result = await run(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        commit2,
        "--list",
        plainPath,
        "--settings",
        "defaults",
      ],
      repo,
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Marks lost: t1");
  } finally {
    await cleanupVersions([commit1, commit2]);
  }
});

test("check and compare report child errors by id without commands or partial tables", async () => {
  const marker = `${MARKER}\n"quoted"`;
  const temp = await makeThrowingVersion(marker);
  const dir = await tempDir();
  try {
    const badPath = await writeList(
      dir,
      "bad.jsonl",
      `${rowJson({ id: "bad", command: marker })}\n`,
    );
    const plainPath = await writeList(dir, "plain.txt", "git status --short\n");
    const check = await run(
      [
        "check",
        "--list",
        badPath,
        "--list",
        plainPath,
        "--settings",
        "defaults",
      ],
      temp.root,
    );
    expect(check.code).toBe(2);
    expect(check.stderr).toContain("bad.jsonl");
    expect(check.stderr).toContain("bad: TypeError in a check");
    expect(check.stderr).not.toContain(MARKER);
    expect(check.stdout).not.toContain("List: bad.jsonl");
    expect(check.stdout).toContain("List: plain.txt");

    const compare = await run(
      [
        "compare",
        "--from",
        ".",
        "--to",
        ".",
        "--list",
        badPath,
        "--settings",
        "defaults",
      ],
      temp.root,
    );
    expect(compare.code).toBe(2);
    expect(compare.stderr).toContain("bad: TypeError in a check");
    expect(compare.stderr).not.toContain(MARKER);
    expect(compare.stdout).toBe("");
  } finally {
    await temp.cleanup();
  }
});
