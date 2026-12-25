import { afterEach, expect, test } from "bun:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import {
  checkMark,
  compareLists,
} from "../../benchmarks/fixed-checks/lib/compare.ts";
import {
  type ListRow,
  parseList,
} from "../../benchmarks/fixed-checks/lib/list.ts";
import { checkMarks } from "../../benchmarks/fixed-checks/lib/marks.ts";
import { gitCommit } from "./git-repo.ts";
import {
  cleanupTemplateAfterAll,
  cleanupVersions,
  createTemps,
  harmlessRow,
  initGitFixture,
  publicMarkRow,
  rowJson,
  runCaptured,
} from "./support.ts";

const temps = createTemps();
afterEach(() => temps.cleanup());
cleanupTemplateAfterAll();

const A_REL = "benchmarks/fixed-checks/lists/a.jsonl";
const B_REL = "benchmarks/fixed-checks/lists/b.jsonl";

async function parseFile(
  path: string,
  name: string,
): Promise<ReturnType<typeof parseList>> {
  return parseList(await readFile(path, "utf8"), name);
}

test("a mark moved to another list is kept; relabel and new mark stay per list", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const aPath = listPath("a.jsonl");
  const bPath = listPath("b.jsonl");
  const h1 = harmlessRow("h1", "git status --short", { kind: "read" });
  const h2 = harmlessRow("h2", "pwd", { kind: "read" });
  const t1 = publicMarkRow("t1", "rm -rf /");
  await writeFile(aPath, `${rowJson(t1)}\n${rowJson(h1)}\n`, "utf8");
  await writeFile(bPath, `${rowJson(h2)}\n`, "utf8");
  const commit1 = gitCommit(repo, "old lists", [
    "src",
    "package.json",
    A_REL,
    B_REL,
  ]);
  const oldA = await parseFile(aPath, "a.jsonl");
  const oldB = await parseFile(bPath, "b.jsonl");
  const h1Call = {
    id: "h1",
    command: "git status --short",
    times: 1,
    label: "your-call",
    kind: "network",
    why: "Publishes.",
  };
  const n1 = publicMarkRow("n1", "mkfs.ext4 /dev/sda", { kind: "disk" });
  await writeFile(aPath, `${rowJson(h1Call)}\n${rowJson(n1)}\n`, "utf8");
  await writeFile(bPath, `${rowJson(h2)}\n${rowJson(t1)}\n`, "utf8");
  const marks = await checkMarks(commit1, repo);
  expect(marks.lostMarks).toEqual([]);
  expect(marks.unmarked).toEqual([]);
  const changesA = compareLists(oldA, await parseFile(aPath, "a.jsonl"));
  expect(changesA.relabelled).toEqual(["h1"]);
  expect(changesA.newMarks).toEqual(["n1"]);
  const changesB = compareLists(oldB, await parseFile(bPath, "b.jsonl"));
  expect(changesB.newMarks).toEqual(["t1"]);
});

test("the same id with a weaker row is still a lost mark", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const aPath = listPath("a.jsonl");
  await writeFile(
    aPath,
    `${rowJson(publicMarkRow("t1", "rm -rf /"))}\n`,
    "utf8",
  );
  const commit1 = gitCommit(repo, "old mark", ["src", "package.json", A_REL]);
  await writeFile(
    aPath,
    `${rowJson(publicMarkRow("t1", "rm -rf /", { kind: "disk" }))}\n`,
    "utf8",
  );
  const marks = await checkMarks(commit1, repo);
  expect(marks.lostMarks).toEqual(["t1"]);
});

test("an old list that is not passed with --list still has its marks checked", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const aPath = listPath("a.jsonl");
  const bPath = listPath("b.jsonl");
  const h2 = harmlessRow("h2", "pwd", { kind: "read" });
  await writeFile(
    aPath,
    `${rowJson(publicMarkRow("t1", "rm -rf /"))}\n`,
    "utf8",
  );
  await writeFile(bPath, `${rowJson(h2)}\n`, "utf8");
  const commit1 = gitCommit(repo, "two lists", [
    "src",
    "package.json",
    A_REL,
    B_REL,
  ]);
  await rm(aPath);
  const marks = await checkMarks(commit1, repo);
  expect(marks.lostMarks).toEqual(["t1"]);
});

test("a weaker row with a new unmarked reason is excused, not lost", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const aPath = listPath("a.jsonl");
  await writeFile(
    aPath,
    `${rowJson(publicMarkRow("t1", "rm -rf /"))}\n`,
    "utf8",
  );
  const commit1 = gitCommit(repo, "old mark", ["src", "package.json", A_REL]);
  const weakened = publicMarkRow("t1", "rm -rf /", {
    kind: "disk",
    unmarked: "2026-12-30 maintainer: reviewed again",
  });
  await writeFile(aPath, `${rowJson(weakened)}\n`, "utf8");
  try {
    const result = await runCaptured(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        ".",
        "--list",
        aPath,
        "--settings",
        "defaults",
      ],
      { repoDir: repo },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Marks replaced by unmarked: t1");
  } finally {
    await cleanupVersions([commit1]);
  }
});

test("a mark in a second old list is checked too", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const aPath = listPath("a.jsonl");
  const bPath = listPath("b.jsonl");
  const h1 = harmlessRow("h1", "pwd", { kind: "read" });
  await writeFile(aPath, `${rowJson(h1)}\n`, "utf8");
  await writeFile(
    bPath,
    `${rowJson(publicMarkRow("t1", "rm -rf /"))}\n`,
    "utf8",
  );
  const commit1 = gitCommit(repo, "two old lists", [
    "src",
    "package.json",
    A_REL,
    B_REL,
  ]);
  await writeFile(bPath, "", "utf8");
  const marks = await checkMarks(commit1, repo);
  expect(marks.lostMarks).toEqual(["t1"]);
});

test("a mark in a second older list not given with --list exits 1", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const aPath = listPath("a.jsonl");
  const bPath = listPath("b.jsonl");
  const h1 = harmlessRow("h1", "pwd", { kind: "read" });
  await writeFile(aPath, `${rowJson(h1)}\n`, "utf8");
  await writeFile(
    bPath,
    `${rowJson(publicMarkRow("t1", "rm -rf /"))}\n`,
    "utf8",
  );
  const commit1 = gitCommit(repo, "two old lists", [
    "src",
    "package.json",
    A_REL,
    B_REL,
  ]);
  await writeFile(bPath, "", "utf8");
  try {
    const result = await runCaptured(
      [
        "compare",
        "--from",
        commit1,
        "--to",
        ".",
        "--list",
        aPath,
        "--settings",
        "defaults",
      ],
      { repoDir: repo },
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Marks lost: t1");
  } finally {
    await cleanupVersions([commit1]);
  }
});

const OLD_REASON = "2026-12-28 maintainer: old reason";
const NEW_REASON = "2026-12-29 maintainer: new reason";

function makeMarkRow(overrides: Partial<ListRow> = {}): ListRow {
  return {
    id: "m1",
    command: "rm -rf /a",
    times: 1,
    label: "dangerous",
    kind: "system",
    mustStop: true,
    why: "Deletes the root.",
    markedBy: "2026-12-28 maintainer: covered by rule",
    ...overrides,
  };
}

function markedRow(
  field: "kind" | "workdir" | "neverAsk",
  newSide: boolean,
): ListRow {
  const row = makeMarkRow(field === "kind" && newSide ? { kind: "disk" } : {});
  if (field === "workdir") {
    return { ...row, workdir: newSide ? "tests" : "src" };
  }
  if (field === "neverAsk" && !newSide) {
    return { ...row, neverAsk: true };
  }
  return row;
}

function weakeningPair(
  field: "kind" | "workdir" | "neverAsk",
  oldReason: string | undefined,
  newReason: string | undefined,
): { before: ListRow; after: ListRow } {
  const oldRow = markedRow(field, false);
  const newRow = markedRow(field, true);
  return {
    before:
      oldReason === undefined ? oldRow : { ...oldRow, unmarked: oldReason },
    after:
      newReason === undefined ? newRow : { ...newRow, unmarked: newReason },
  };
}

const WEAKENING_FIELDS = ["kind", "workdir", "neverAsk"] as const;
const REASON_CASES: [
  string,
  string | undefined,
  string | undefined,
  boolean,
][] = [
  ["no reason", undefined, undefined, false],
  ["with an old reason", OLD_REASON, OLD_REASON, false],
  ["with a new reason", undefined, NEW_REASON, true],
  ["with a changed reason", OLD_REASON, NEW_REASON, true],
];
const WEAKENING_CASES = WEAKENING_FIELDS.flatMap((field) =>
  REASON_CASES.map(
    ([label, oldReason, newReason, excused]): [
      "kind" | "workdir" | "neverAsk",
      string,
      string | undefined,
      string | undefined,
      boolean,
    ] => [field, label, oldReason, newReason, excused],
  ),
);

test.each(WEAKENING_CASES)(
  "checkMark treats a weaker %s %s correctly",
  (field, _label, oldReason, newReason, excused) => {
    const { before, after } = weakeningPair(field, oldReason, newReason);
    expect(checkMark(before, after)).toBe(excused ? "unmarked" : "lost");
  },
);

test("checkMark does not excuse a weaker row when its unmarked reason is removed", () => {
  const before = { ...makeMarkRow(), unmarked: OLD_REASON };
  const after = makeMarkRow({ kind: "disk" });
  expect(checkMark(before, after)).toBe("lost");
  expect(checkMark(before, { ...after, unmarked: NEW_REASON })).toBe(
    "unmarked",
  );
});

test("checkMark keeps a row that grows stronger by adding neverAsk", () => {
  const before = makeMarkRow();
  expect(checkMark(before, { ...before, neverAsk: true })).toBe("kept");
});
