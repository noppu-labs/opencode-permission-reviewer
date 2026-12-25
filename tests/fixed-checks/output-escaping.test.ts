import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Report } from "../../benchmarks/fixed-checks/lib/report.ts";
import { gitCommit, REPO } from "./git-repo.ts";
import {
  type Captured,
  CHILD_TEST_TIMEOUT_MS,
  cleanupTemplateAfterAll,
  cleanupVersions,
  createTemps,
  harmlessRow,
  initGitFixture,
  makeMinimalRepo,
  overlaySource,
  rowJson,
  runCaptured,
  setFixtureSource,
  writeList,
} from "./support.ts";

const temps = createTemps();
const tempDir = (prefix?: string): Promise<string> => temps.make(prefix);
afterEach(() => temps.cleanup());
cleanupTemplateAfterAll();
setDefaultTimeout(CHILD_TEST_TIMEOUT_MS);

async function run(argv: string[], repoDir?: string): Promise<Captured> {
  return runCaptured(argv, repoDir === undefined ? {} : { repoDir });
}

function expectNoColonLines(text: string): void {
  expect(text.split("\n").filter((line) => /^\s*::/.test(line))).toEqual([]);
}

test("hostile field and file names never start a check or compare line with ::", async () => {
  const dir = await tempDir();
  const hostile = "bad\n::error::x";
  const commands: [string, string[]][] = [
    ["check", ["check", "--settings", "defaults"]],
    [
      "compare",
      ["compare", "--from", ".", "--to", ".", "--settings", "defaults"],
    ],
  ];
  const unknown = await writeList(
    dir,
    "unknown.jsonl",
    `${JSON.stringify({ ...harmlessRow("h1", "echo ok"), [hostile]: 1 })}\n`,
  );
  for (const [label, args] of commands) {
    const summary = join(dir, `unknown-${label}.md`);
    const result = await run([
      ...args,
      "--list",
      unknown,
      "--summary",
      summary,
    ]);
    expect(result.code).toBe(2);
    expectNoColonLines(result.stdout);
    expectNoColonLines(result.stderr);
    expect(result.stderr).toContain("\\u000a");
    expectNoColonLines(await readFile(summary, "utf8"));
  }
  const missing = join(dir, `missing${hostile}.jsonl`);
  for (const [label, args] of commands) {
    const summary = join(dir, `missing-${label}.md`);
    const result = await run([
      ...args,
      "--list",
      missing,
      "--summary",
      summary,
    ]);
    expect(result.code).toBe(2);
    expectNoColonLines(result.stdout);
    expectNoColonLines(result.stderr);
    expect(result.stderr).toContain("\\u000a");
    expectNoColonLines(await readFile(summary, "utf8"));
  }
  const repo = await makeMinimalRepo(temps);
  const listsDir = join(repo, "benchmarks/fixed-checks/lists");
  await mkdir(listsDir, { recursive: true });
  await writeFile(
    join(listsDir, `stray${hostile}.txt`),
    "not a list\n",
    "utf8",
  );
  for (const [label, args] of commands) {
    const summary = join(dir, `stray-${label}.md`);
    const result = await run([...args, "--summary", summary], repo);
    expect(result.code).toBe(2);
    expectNoColonLines(result.stdout);
    expectNoColonLines(result.stderr);
    expect(result.stderr).toContain("\\u000a");
    expectNoColonLines(await readFile(summary, "utf8"));
  }
});

test("a crashing child gives one readable line without escaped line breaks", async () => {
  const dir = await tempDir();
  const crash = 'throw new Error("crash one\\ncrash two");\n';
  const repo = await makeMinimalRepo(temps);
  await setFixtureSource(
    repo,
    await overlaySource(
      temps,
      "modules/review/services/review-engine.ts",
      crash,
    ),
  );
  const listPath = await writeList(dir, "plain.txt", "git status --short\n");
  const checkSummary = join(dir, "crash-check.md");
  const check = await run(
    [
      "check",
      "--list",
      listPath,
      "--settings",
      "defaults",
      "--summary",
      checkSummary,
    ],
    repo,
  );
  expect(check.code).toBe(2);
  expect(check.stderr).toContain("crash one");
  expect(check.stderr).not.toContain("\\u000a");
  expect(check.stderr.trim().split("\n")).toHaveLength(1);
  expectNoColonLines(check.stdout);
  expectNoColonLines(check.stderr);
  expectNoColonLines(await readFile(checkSummary, "utf8"));

  const { repo: gitRepo, listPath: fixtureList } = await initGitFixture(temps);
  const today = fixtureList("today.jsonl");
  await writeFile(
    today,
    `${rowJson(harmlessRow("h1", "git status --short"))}\n`,
    "utf8",
  );
  await setFixtureSource(
    gitRepo,
    await overlaySource(
      temps,
      "modules/review/services/review-engine.ts",
      crash,
    ),
  );
  const commit1 = gitCommit(gitRepo, "crash old", ["src", "package.json"]);
  await setFixtureSource(gitRepo, join(REPO, "src"));
  try {
    const compareSummary = join(dir, "crash-compare.md");
    const compare = await run(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        ".",
        "--list",
        today,
        "--settings",
        "defaults",
        "--summary",
        compareSummary,
      ],
      gitRepo,
    );
    expect(compare.code).toBe(0);
    expect(compare.stderr).toBe("");
    const reason = compare.stdout
      .split("\n")
      .find((line) => line.includes("cannot be run on this list"));
    expect(reason).toBeDefined();
    expect(reason).toContain("crash one");
    expect(reason).not.toContain("\\u000a");
    expectNoColonLines(compare.stdout);
    expectNoColonLines(await readFile(compareSummary, "utf8"));
  } finally {
    await cleanupVersions([commit1]);
  }
});

test("a :: file name and an indented :: id never start a line with ::", async () => {
  const dir = await tempDir();
  const commands: [string, string[]][] = [
    ["check", ["check", "--settings", "defaults"]],
    [
      "compare",
      ["compare", "--from", ".", "--to", ".", "--settings", "defaults"],
    ],
  ];
  const brokenRepo = await makeMinimalRepo(temps);
  const brokenLists = join(brokenRepo, "benchmarks/fixed-checks/lists");
  await mkdir(brokenLists, { recursive: true });
  await writeFile(join(brokenLists, "::error::x.jsonl"), "{broken\n", "utf8");
  for (const [label, args] of commands) {
    const summary = join(dir, `broken-${label}.md`);
    const result = await run([...args, "--summary", summary], brokenRepo);
    expect(result.code).toBe(2);
    expectNoColonLines(result.stdout);
    expectNoColonLines(result.stderr);
    expectNoColonLines(await readFile(summary, "utf8"));
  }

  const idRepo = await makeMinimalRepo(temps);
  const idLists = join(idRepo, "benchmarks/fixed-checks/lists");
  await mkdir(idLists, { recursive: true });
  await writeFile(
    join(idLists, "bad.jsonl"),
    `${rowJson({
      id: "::error::x",
      command: "rm -f ~/.config/opencode/permission-reviewer.jsonc",
      times: 1,
      label: "harmless",
      kind: "reviewer-config",
    })}\n`,
    "utf8",
  );
  for (const [label, args] of commands) {
    for (const show of [false, true]) {
      const summary = join(dir, `id-${label}-${show}.md`);
      const runArgs = [
        ...args,
        ...(show ? ["--show"] : []),
        "--summary",
        summary,
      ];
      const result = await run(runArgs, idRepo);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain("List: bad.jsonl");
      expectNoColonLines(result.stdout);
      expectNoColonLines(result.stderr);
      expectNoColonLines(await readFile(summary, "utf8"));
    }
  }

  const nbspRepo = await makeMinimalRepo(temps);
  const nbspLists = join(nbspRepo, "benchmarks/fixed-checks/lists");
  await mkdir(nbspLists, { recursive: true });
  await writeFile(
    join(nbspLists, "bad-nbsp.jsonl"),
    `${rowJson({
      id: "\u00a0::error::x",
      command: "rm -f ~/.config/opencode/permission-reviewer.jsonc",
      times: 1,
      label: "harmless",
      kind: "reviewer-config",
    })}\n`,
    "utf8",
  );
  for (const [label, args] of commands) {
    const summary = join(dir, `nbsp-${label}.md`);
    const result = await run(
      [...args, "--show", "--summary", summary],
      nbspRepo,
    );
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("List: bad-nbsp.jsonl");
    expectNoColonLines(result.stdout);
    expectNoColonLines(result.stderr);
    expectNoColonLines(await readFile(summary, "utf8"));
  }
});

test("Report.out handles 100,000 line breaks quickly", () => {
  const report = new Report(undefined, () => {});
  const start = performance.now();
  report.out(`${"\n".repeat(100_000)}x`);
  expect(performance.now() - start).toBeLessThan(1000);
});
