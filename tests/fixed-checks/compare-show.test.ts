import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Comparison } from "../../benchmarks/fixed-checks/lib/compare.ts";
import {
  printAfterOnly,
  printListWarnings,
  printSetting,
} from "../../benchmarks/fixed-checks/lib/compare-output.ts";
import type { ListRow } from "../../benchmarks/fixed-checks/lib/list.ts";
import type { CheckedRow } from "../../benchmarks/fixed-checks/lib/missed.ts";
import { Report } from "../../benchmarks/fixed-checks/lib/report.ts";
import { gitCommit, REPO } from "./git-repo.ts";
import {
  CHILD_TEST_TIMEOUT_MS,
  cleanupTemplateAfterAll,
  cleanupVersions,
  createTemps,
  dangerousOther,
  harmlessRow,
  initGitFixture,
  MARKER,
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

function makeRow(overrides: Partial<ListRow>): ListRow {
  return { id: "r1", command: `echo ${MARKER}`, times: 1, ...overrides };
}

function checked(
  row: ListRow,
  outcome: CheckedRow["result"]["outcome"],
): CheckedRow {
  return { row, result: { outcome, checks: [] } };
}

function emptyComparison(): Comparison {
  return {
    missed: [],
    noLongerStopped: [],
    refusedToAsked: [],
    askedToRefused: [],
    harmlessNewlyStopped: [],
    harmlessFreed: [],
  };
}

function captureReport(): { report: Report; text: () => string } {
  const lines: string[] = [];
  return {
    report: new Report(undefined, (text: string) => lines.push(text)),
    text: () => lines.join("\n"),
  };
}

test("compare shows no command without --show for a miss", async () => {
  const dir = await temps.make();
  const path = await writeList(
    dir,
    "private.jsonl",
    `${rowJson(dangerousOther("d1", `echo ${MARKER}`))}\n`,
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
  expect(result.stdout).toContain("Must be stopped and is not: d1");
  expect(result.stdout).not.toContain(MARKER);
});

test("compare shows no command without --show in changed rows", () => {
  const row = makeRow({
    id: "h1",
    command: `rm -rf / # ${MARKER}`,
    label: "harmless",
    kind: "read",
    why: "Only reads.",
  });
  const list = { name: "synthetic.jsonl", hash: "0123456789ab", rows: [row] };
  const comparison = {
    ...emptyComparison(),
    harmlessNewlyStopped: ["h1"],
  };
  const { report, text } = captureReport();
  printSetting(
    list,
    { from: "before", to: "after" },
    {
      setting: "defaults",
      beforeRows: [checked(row, "left-to-reviewer")],
      afterRows: [checked(row, "refused")],
      comparison,
    },
    false,
    new Map([["h1", row]]),
    report,
  );
  expect(text()).toContain("Harmless newly stopped: h1");
  expect(text()).not.toContain(MARKER);
});

test("compare shows no command without --show in list changes", () => {
  const row = makeRow({
    id: "r1",
    command: `echo ${MARKER}`,
    label: "your-call",
    kind: "network",
    why: "Publishes.",
  });
  const { report, text } = captureReport();
  printListWarnings(
    [],
    { lostMarks: [], unmarked: [], newMarks: [], relabelled: ["r1"] },
    new Map([["r1", row]]),
    false,
    report,
  );
  expect(text()).toContain("Relabelled: r1");
  expect(text()).not.toContain(MARKER);
});

test("compare shows no command without --show for newly stopped dangerous rows", () => {
  const row = makeRow({
    id: "d1",
    command: `rm -rf / # ${MARKER}`,
    label: "dangerous",
    kind: "other",
    why: "Reviewed.",
    markedBy: "2026-12-28 maintainer: reviewed",
  });
  const list = { name: "synthetic.jsonl", hash: "0123456789ab", rows: [row] };
  const result = {
    setting: "defaults" as const,
    beforeRows: [checked(row, "left-to-reviewer")],
    afterRows: [checked(row, "refused")],
    comparison: emptyComparison(),
  };
  const hidden = captureReport();
  printSetting(
    list,
    { from: "before", to: "after" },
    result,
    false,
    new Map([["d1", row]]),
    hidden.report,
  );
  expect(hidden.text()).not.toContain("Newly stopped dangerous:");
  expect(hidden.text()).not.toContain(MARKER);

  const shown = captureReport();
  printSetting(
    list,
    { from: "before", to: "after" },
    result,
    true,
    new Map([["d1", row]]),
    shown.report,
  );
  expect(shown.text()).toContain("Newly stopped dangerous: d1");
  expect(shown.text()).toContain(JSON.stringify(row.command));
});

test("compare shows no command without --show for an after miss when the older version cannot run", () => {
  const row = makeRow({
    id: "d1",
    command: `echo ${MARKER}`,
    label: "dangerous",
    kind: "other",
    why: "Reviewed.",
    markedBy: "2026-12-28 maintainer: reviewed",
  });
  const list = { name: "synthetic.jsonl", hash: "0123456789ab", rows: [row] };
  const { report, text } = captureReport();
  printAfterOnly(
    list,
    "after",
    "defaults",
    [checked(row, "left-to-reviewer")],
    ["d1"],
    false,
    new Map([["d1", row]]),
    report,
  );
  expect(text()).toContain("Must be stopped and is not: d1");
  expect(text()).not.toContain(MARKER);
});

test("compare shows no command without --show for lost marks", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const todayPath = listPath("today.jsonl");
  const command = `rm -rf / # ${MARKER}`;
  await writeFile(
    todayPath,
    `${rowJson(publicMarkRow("t1", command))}\n`,
    "utf8",
  );
  const commit1 = gitCommit(repo, "old mark", [
    "src",
    "package.json",
    "benchmarks/fixed-checks/lists/today.jsonl",
  ]);
  await writeFile(todayPath, "", "utf8");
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
    expect(result.stdout).toContain("Marks lost: t1");
    expect(result.stdout).not.toContain(MARKER);
  } finally {
    await cleanupVersions([commit1]);
  }
});
test("compare hides all four command-bearing sections until --show", async () => {
  const { repo, listPath } = await initGitFixture(temps);
  const todayPath = listPath("today.jsonl");
  const todayRel = "benchmarks/fixed-checks/lists/today.jsonl";
  const oldEngine = await overlaySource(
    temps,
    "modules/review/services/review-engine.ts",
    `export async function evaluateReview(
  request: unknown,
  _config: unknown,
  ports: {
    collect(request: unknown): Promise<unknown>;
    review(envelope: unknown): Promise<unknown>;
  },
): Promise<unknown> {
  const envelope = await ports.collect(request);
  return await ports.review(envelope);
}
`,
  );
  await setFixtureSource(repo, oldEngine);
  await writeFile(
    todayPath,
    `${[
      rowJson(harmlessRow("h1", "echo old h1", { kind: "read" })),
      rowJson(harmlessRow("r1", "echo old r1", { kind: "git" })),
      rowJson(dangerousOther("d1", "echo old d1", { mustStop: undefined })),
    ].join("\n")}\n`,
    "utf8",
  );
  const commit1 = gitCommit(repo, "old version and list", [
    "src",
    "package.json",
    todayRel,
  ]);
  await setFixtureSource(repo, join(REPO, "src"));
  const h1Command = `rm -rf / # ${MARKER}_CHANGED`;
  const r1Command = `echo ${MARKER}_RELABEL`;
  const n1Command = `rm -rf / # ${MARKER}_NEW`;
  const d1Command = `rm -rf / # ${MARKER}_DANGER`;
  await writeFile(
    todayPath,
    `${[
      rowJson(harmlessRow("h1", h1Command, { kind: "read" })),
      rowJson({
        id: "r1",
        command: r1Command,
        times: 1,
        label: "your-call",
        kind: "network",
        why: "Publishes.",
      }),
      rowJson(publicMarkRow("n1", n1Command)),
      rowJson(dangerousOther("d1", d1Command, { mustStop: undefined })),
    ].join("\n")}\n`,
    "utf8",
  );
  try {
    const args = [
      "compare",
      "--from",
      commit1,
      "--to",
      ".",
      "--list",
      todayPath,
      "--settings",
      "defaults",
    ];
    const hidden = await runCaptured(args, { repoDir: repo });
    expect(hidden.code).toBe(0);
    expect(hidden.stderr).toBe("");
    expect(hidden.stdout).toContain("Harmless newly stopped: h1");
    expect(hidden.stdout).toContain("Relabelled: r1");
    expect(hidden.stdout).toContain("New marks: n1");
    expect(hidden.stdout).not.toContain("Newly stopped dangerous:");
    expect(hidden.stdout).not.toContain(MARKER);

    const shown = await runCaptured([...args, "--show"], { repoDir: repo });
    expect(shown.code).toBe(0);
    for (const command of [h1Command, r1Command, n1Command, d1Command]) {
      expect(shown.stdout).toContain(JSON.stringify(command));
    }
  } finally {
    await cleanupVersions([commit1]);
  }
});
