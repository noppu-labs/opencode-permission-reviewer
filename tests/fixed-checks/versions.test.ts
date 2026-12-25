import { afterAll, beforeAll, expect, test } from "bun:test";
import { access, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkCommand } from "../../benchmarks/fixed-checks/lib/core.ts";
import { openVersion } from "../../benchmarks/fixed-checks/lib/open-version.ts";
import { answerRows } from "../../benchmarks/fixed-checks/lib/run-version.ts";
import {
  runVersion,
  unpackVersion,
} from "../../benchmarks/fixed-checks/lib/versions.ts";
import { GIT_IDENTITY, gitIn, REPO, VERSIONS_DIR } from "./git-repo.ts";
import { restorePretendHome, setUpPretendHome } from "./pretend-home.ts";
import { CHILD_TEST_TIMEOUT_MS } from "./support.ts";
import { makeThrowingVersion } from "./version-fixture.ts";

beforeAll(() => setUpPretendHome());
afterAll(() => restorePretendHome());

test(
  "runVersion on the working copy matches checkCommand for three commands",
  async () => {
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
  },
  CHILD_TEST_TIMEOUT_MS,
);

test(
  "runVersion ignores OPENCODE_CONFIG and XDG_CONFIG_HOME from the parent",
  async () => {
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
  },
  CHILD_TEST_TIMEOUT_MS,
);

test(
  "runVersion does not load a .env from its working directory",
  async () => {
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
          pathToFileURL(
            join(tempRepo, "benchmarks/fixed-checks/lib/versions.ts"),
          ).href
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
  },
  CHILD_TEST_TIMEOUT_MS,
);

test(
  "unpackVersion HEAD gives a folder with src/index.ts and is reused",
  async () => {
    const first = await unpackVersion("HEAD");
    await access(join(first.root, "src/index.ts"));
    expect(await unpackVersion("HEAD")).toEqual(first);
  },
  CHILD_TEST_TIMEOUT_MS,
);

test(
  "unpackVersion names the working copy and HEAD",
  async () => {
    expect(await unpackVersion(".")).toEqual({
      root: REPO,
      name: "working copy",
    });
    const head = await unpackVersion("HEAD");
    const short = head.name.replace(/^HEAD /, "");
    expect(head.name).toBe(`HEAD ${short}`);
    expect(short).toMatch(/^[0-9a-f]{7,}$/);
  },
  CHILD_TEST_TIMEOUT_MS,
);

test(
  "unpackVersion names a small repository's tag, branch and full commit",
  async () => {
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
  },
  CHILD_TEST_TIMEOUT_MS,
);

test(
  "answerRows gives the same results as runVersion and lists throwing row ids",
  async () => {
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
      expect(bad.errors.map((error) => error.id)).toEqual([
        "bad-row",
        "own-row",
      ]);
      expect(bad.errors[0]?.message).toBe("TypeError in a check");
      expect(bad.errors[0]?.message).not.toContain(
        "THROW_MARKER_NEVER_PRINTED",
      );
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
  },
  CHILD_TEST_TIMEOUT_MS,
);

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

test(
  "unpackVersion rejects an unknown ref with the ref in the text",
  async () => {
    await expect(unpackVersion("no-such-ref")).rejects.toThrow("no-such-ref");
  },
  CHILD_TEST_TIMEOUT_MS,
);

test(
  "a version with an empty src rejects with is missing in this version",
  async () => {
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
  },
  CHILD_TEST_TIMEOUT_MS,
);
