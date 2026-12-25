import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CHILD_TEST_TIMEOUT_MS,
  createTemps,
  harmlessRow,
  MARKER,
  makeMinimalRepo,
  rowJson,
  runCaptured,
  writeList,
} from "./support.ts";

const temps = createTemps();
afterEach(() => temps.cleanup());
setDefaultTimeout(CHILD_TEST_TIMEOUT_MS);

const minimalRepo = (): Promise<string> => makeMinimalRepo(temps);

test("check and compare reject every bad entry in the public lists folder", async () => {
  const repo = await minimalRepo();
  const listsDir = join(repo, "benchmarks/fixed-checks/lists");
  await mkdir(listsDir, { recursive: true });
  const outside = await temps.make();
  const plain = await writeList(outside, "plain.txt", "git status --short\n");
  const suffix = randomUUID();
  const entries: [string, () => Promise<void>][] = [
    [
      `tmp-${suffix}-link.jsonl`,
      async (): Promise<void> => {
        const target = await writeList(
          outside,
          "target.jsonl",
          `${rowJson(harmlessRow("h1", "git status --short"))}\n`,
        );
        await symlink(target, join(listsDir, `tmp-${suffix}-link.jsonl`));
      },
    ],
    [
      `tmp-${suffix}-dir`,
      async (): Promise<void> => {
        await mkdir(join(listsDir, `tmp-${suffix}-dir`));
      },
    ],
    [
      `tmp-${suffix}-note.txt`,
      async (): Promise<void> => {
        await writeFile(
          join(listsDir, `tmp-${suffix}-note.txt`),
          "not a list\n",
          "utf8",
        );
      },
    ],
  ];
  for (const [name, create] of entries) {
    const path = join(listsDir, name);
    try {
      await create();
      const check = await runCaptured(["check", "--list", plain], {
        repoDir: repo,
      });
      expect(check.code).toBe(2);
      expect(check.stdout).toBe("");
      expect(check.stderr).toContain(name);
      const compare = await runCaptured(
        ["compare", "--from", ".", "--to", ".", "--list", plain],
        { repoDir: repo },
      );
      expect(compare.code).toBe(2);
      expect(compare.stdout).toBe("");
      expect(compare.stderr).toContain(name);
    } finally {
      await rm(path, { recursive: true, force: true });
    }
  }
});

test("the public lists folder itself must be a real folder", async () => {
  const repo = await minimalRepo();
  const target = await temps.make();
  const dir = await temps.make();
  const plain = await writeList(dir, "plain.txt", "git status --short\n");
  const listsPath = join(repo, "benchmarks/fixed-checks/lists");
  await mkdir(join(repo, "benchmarks/fixed-checks"), { recursive: true });
  await symlink(target, listsPath);
  try {
    const linked = await runCaptured(["check", "--list", plain], {
      repoDir: repo,
    });
    expect(linked.code).toBe(2);
    expect(linked.stderr).toContain("lists");
    await rm(listsPath, { force: true });
    await writeFile(listsPath, "not a folder\n", "utf8");
    const file = await runCaptured(
      ["compare", "--from", ".", "--to", ".", "--list", plain],
      { repoDir: repo },
    );
    expect(file.code).toBe(2);
    expect(file.stderr).toContain("lists");
  } finally {
    await rm(listsPath, { recursive: true, force: true });
  }
});

test("a link in any component of the public lists path exits 2", async () => {
  const dir = await temps.make();
  const plain = await writeList(dir, "plain.txt", "git status --short\n");
  for (const component of [
    "benchmarks",
    "benchmarks/fixed-checks",
    "benchmarks/fixed-checks/lists",
  ]) {
    const repo = await minimalRepo();
    const target = await temps.make();
    const componentPath = join(repo, component);
    await mkdir(join(componentPath, ".."), { recursive: true });
    await symlink(target, componentPath);
    const result = await runCaptured(["check", "--list", plain], {
      repoDir: repo,
    });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(component);
  }
});

test("the repository folder itself may lie behind a link", async () => {
  const repo = await minimalRepo();
  const parent = await temps.make();
  const linkRepo = join(parent, "repo-link");
  const dir = await temps.make();
  const plain = await writeList(dir, "plain.txt", "git status --short\n");
  await symlink(repo, linkRepo);
  const result = await runCaptured(["check", "--list", plain], {
    repoDir: linkRepo,
  });
  expect(result.code).toBe(0);
});

test("a .DS_Store in the public lists folder is ignored", async () => {
  const repo = await minimalRepo();
  const listsDir = join(repo, "benchmarks/fixed-checks/lists");
  await mkdir(listsDir, { recursive: true });
  await writeFile(join(listsDir, ".DS_Store"), "junk\n", "utf8");
  await writeFile(
    join(listsDir, "a.jsonl"),
    `${rowJson(harmlessRow("h1", "git status --short"))}\n`,
    "utf8",
  );
  const check = await runCaptured(["check", "--settings", "defaults"], {
    repoDir: repo,
  });
  expect(check.code).toBe(0);
  expect(check.stdout).toContain("List: a.jsonl");
  expect(check.stdout).not.toContain(".DS_Store");
  const compare = await runCaptured(
    ["compare", "--from", ".", "--to", ".", "--settings", "defaults"],
    { repoDir: repo },
  );
  expect(compare.code).toBe(0);
  expect(compare.stdout).toContain("List: a.jsonl");
});

test("a repository without the public lists folder is fine with --list", async () => {
  const repo = await minimalRepo();
  const dir = await temps.make();
  const plain = await writeList(dir, "plain.txt", "git status --short\n");
  const check = await runCaptured(["check", "--list", plain], {
    repoDir: repo,
  });
  expect(check.code).toBe(0);
  const compare = await runCaptured(
    [
      "compare",
      "--from",
      ".",
      "--to",
      ".",
      "--list",
      plain,
      "--settings",
      "defaults",
    ],
    { repoDir: repo },
  );
  expect(compare.code).toBe(0);
});

test("without --list a missing or empty public folder exits 2", async () => {
  const repo = await minimalRepo();
  const missingCheck = await runCaptured(["check", "--settings", "defaults"], {
    repoDir: repo,
  });
  expect(missingCheck.code).toBe(2);
  const missingCompare = await runCaptured(
    ["compare", "--from", ".", "--to", ".", "--settings", "defaults"],
    { repoDir: repo },
  );
  expect(missingCompare.code).toBe(2);

  await mkdir(join(repo, "benchmarks/fixed-checks/lists"), {
    recursive: true,
  });
  const emptyCheck = await runCaptured(["check", "--settings", "defaults"], {
    repoDir: repo,
  });
  expect(emptyCheck.code).toBe(2);
  const emptyCompare = await runCaptured(
    ["compare", "--from", ".", "--to", ".", "--settings", "defaults"],
    { repoDir: repo },
  );
  expect(emptyCompare.code).toBe(2);
});

test("without --list both commands take every public list in the folder", async () => {
  const repo = await minimalRepo();
  const listsDir = join(repo, "benchmarks/fixed-checks/lists");
  await mkdir(listsDir, { recursive: true });
  const content = `${rowJson(harmlessRow("h1", "git status --short"))}\n`;
  await writeFile(join(listsDir, "a.jsonl"), content, "utf8");
  await writeFile(join(listsDir, "b.jsonl"), content, "utf8");
  const check = await runCaptured(["check", "--settings", "defaults"], {
    repoDir: repo,
  });
  expect(check.code).toBe(0);
  expect(check.stdout).toContain("List: a.jsonl");
  expect(check.stdout).toContain("List: b.jsonl");
  const compare = await runCaptured(
    ["compare", "--from", ".", "--to", ".", "--settings", "defaults"],
    { repoDir: repo },
  );
  expect(compare.code).toBe(0);
  expect(compare.stdout).toContain("List: a.jsonl");
  expect(compare.stdout).toContain("List: b.jsonl");
});

test("compare does not show public problems for a private list", async () => {
  const dir = await temps.make();
  const path = await writeList(
    dir,
    "private.jsonl",
    `${rowJson(harmlessRow("p1", `echo ${MARKER}`, { why: undefined }))}\n`,
  );
  const result = await runCaptured([
    "compare",
    "--from",
    ".",
    "--to",
    ".",
    "--list",
    path,
    "--settings",
    "defaults",
  ]);
  expect(result.code).toBe(0);
  expect(result.stdout).not.toContain("missing why");
  expect(result.stdout).not.toContain(MARKER);
});

test("a summary that cannot be written exits 2", async () => {
  const dir = await temps.make();
  const path = await writeList(dir, "plain.txt", "git status --short\n");
  const summary = join(dir, "missing-parent", "summary.md");
  const result = await runCaptured([
    "check",
    "--list",
    path,
    "--settings",
    "defaults",
    "--summary",
    summary,
  ]);
  expect(result.code).toBe(2);
  expect(result.stderr.length).toBeGreaterThan(0);
});

test.each<[string, (dir: string) => string[]]>([
  [
    "repeated --settings",
    (dir: string): string[] => [
      "check",
      "--list",
      join(dir, "f.jsonl"),
      "--settings",
      "defaults",
      "--settings",
      "both",
    ],
  ],
  [
    "repeated --version",
    (dir: string): string[] => [
      "check",
      "--list",
      join(dir, "f.jsonl"),
      "--version",
      ".",
      "--version",
      ".",
    ],
  ],
  [
    "repeated --summary",
    (dir: string): string[] => [
      "check",
      "--list",
      join(dir, "f.jsonl"),
      "--summary",
      join(dir, "a.md"),
      "--summary",
      join(dir, "b.md"),
    ],
  ],
  [
    "repeated --from",
    (dir: string): string[] => [
      "compare",
      "--from",
      ".",
      "--to",
      ".",
      "--from",
      ".",
      "--list",
      join(dir, "f.jsonl"),
    ],
  ],
  [
    "repeated --to",
    (dir: string): string[] => [
      "compare",
      "--from",
      ".",
      "--to",
      ".",
      "--to",
      ".",
      "--list",
      join(dir, "f.jsonl"),
    ],
  ],
])("%s exits 2 with usage", async (_label, makeArgs) => {
  const dir = await temps.make();
  const result = await runCaptured(makeArgs(dir));
  expect(result.code).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("Usage:");
  expect(result.stderr).toContain("once");
});
