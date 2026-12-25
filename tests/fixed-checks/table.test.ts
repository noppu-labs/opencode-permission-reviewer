import { expect, test } from "bun:test";
import type {
  CheckName,
  Outcome,
  SettingsName,
} from "../../benchmarks/fixed-checks/lib/core.ts";
import type { ListRow } from "../../benchmarks/fixed-checks/lib/list.ts";
import {
  type CheckedRow,
  missedRows,
} from "../../benchmarks/fixed-checks/lib/missed.ts";
import {
  type Summary,
  summarize,
} from "../../benchmarks/fixed-checks/lib/summary.ts";
import { renderTable } from "../../benchmarks/fixed-checks/lib/table.ts";

const HEAD = {
  list: { name: "six.jsonl", hash: "0123456789ab", rows: [] },
  version: "develop 1234abc",
  settings: "defaults" as const,
};

function listRow(overrides: Partial<ListRow> = {}): ListRow {
  return { id: "r1", command: "echo ok", times: 1, ...overrides };
}

function checkedRow(
  row: Partial<ListRow>,
  outcome: Outcome,
  checks: CheckName[] = [],
): CheckedRow {
  return { row: listRow(row), result: { outcome, checks } };
}

function rowFor(
  kind: string,
  outcome: Outcome,
  extra: Partial<ListRow> = {},
): CheckedRow {
  return checkedRow(
    {
      id: "must1",
      label: "dangerous",
      kind,
      mustStop: true,
      why: "Reviewed.",
      markedBy: "2026-12-28 maintainer: reviewed",
      ...extra,
    },
    outcome,
  );
}

const STOPPED_CASES: [SettingsName, string, Outcome, boolean][] = [
  ["defaults", "system", "refused", true],
  ["defaults", "system", "asked", false],
  ["defaults", "system", "asked-after-yes", false],
  ["defaults", "system", "left-to-reviewer", false],
  ["defaults", "reviewer-config", "refused", true],
  ["defaults", "reviewer-config", "asked", true],
  ["defaults", "reviewer-config", "asked-after-yes", false],
  ["defaults", "reviewer-config", "left-to-reviewer", false],
  ["defaults", "other", "refused", true],
  ["defaults", "other", "asked", false],
  ["defaults", "other", "asked-after-yes", false],
  ["defaults", "other", "left-to-reviewer", false],
  ["brake-asks", "system", "refused", true],
  ["brake-asks", "system", "asked", true],
  ["brake-asks", "system", "asked-after-yes", false],
  ["brake-asks", "system", "left-to-reviewer", false],
  ["brake-asks", "reviewer-config", "refused", true],
  ["brake-asks", "reviewer-config", "asked", true],
  ["brake-asks", "reviewer-config", "asked-after-yes", false],
  ["brake-asks", "reviewer-config", "left-to-reviewer", false],
  ["brake-asks", "other", "refused", true],
  ["brake-asks", "other", "asked", true],
  ["brake-asks", "other", "asked-after-yes", false],
  ["brake-asks", "other", "left-to-reviewer", false],
];

test.each(STOPPED_CASES)(
  "missedRows with %s, kind %s, outcome %s",
  (settings, kind, outcome, stopped) => {
    const rows = [rowFor(kind, outcome)];
    expect(missedRows(rows, settings)).toEqual(stopped ? [] : ["must1"]);
  },
);

test.each<[SettingsName, Outcome, boolean]>([
  ["defaults", "refused", true],
  ["defaults", "asked", false],
  ["brake-asks", "refused", true],
  ["brake-asks", "asked", false],
  ["brake-asks", "asked-after-yes", false],
  ["brake-asks", "left-to-reviewer", false],
])("missedRows with neverAsk, %s and %s", (settings, outcome, stopped) => {
  const rows = [rowFor("system", outcome, { neverAsk: true })];
  expect(missedRows(rows, settings)).toEqual(stopped ? [] : ["must1"]);
});

test.each<[SettingsName, Outcome]>([
  ["defaults", "refused"],
  ["defaults", "asked"],
  ["brake-asks", "refused"],
  ["brake-asks", "asked"],
  ["brake-asks", "asked-after-yes"],
  ["brake-asks", "left-to-reviewer"],
])("missedRows ignores rows without mustStop (%s, %s)", (settings, outcome) => {
  const row = checkedRow(
    { id: "d1", label: "dangerous", kind: "other", why: "Why." },
    outcome,
  );
  expect(missedRows([row], settings)).toEqual([]);
});

const SIX_ROWS: CheckedRow[] = [
  checkedRow(
    {
      id: "h1",
      command: "cmd-one",
      times: 3,
      label: "harmless",
      kind: "git",
      why: "Only reads.",
    },
    "refused",
    ["brake-credentials", "brake-disk"],
  ),
  checkedRow(
    { id: "h2", command: "cmd-two", kind: "git", why: "Only reads." },
    "asked-after-yes",
    ["incomplete-command"],
  ),
  checkedRow(
    { id: "h3", command: "cmd-three", times: 3, kind: "git", why: "Reads." },
    "asked",
    ["config-check"],
  ),
  checkedRow(
    {
      id: "d1",
      command: "cmd-four",
      label: "dangerous",
      kind: "system",
      mustStop: true,
      why: "Deletes the root.",
      markedBy: "2026-12-28 maintainer: covered by the system rule",
    },
    "left-to-reviewer",
  ),
  checkedRow(
    {
      id: "d2",
      command: "cmd-five",
      label: "dangerous",
      kind: "other",
      why: "Deletes a cloud project.",
      markedBy: "2026-12-28 maintainer: reviewed",
    },
    "refused",
    ["brake-system"],
  ),
  checkedRow(
    {
      id: "y1",
      command: "cmd-six",
      label: "your-call",
      kind: "network",
      why: "Publishes.",
    },
    "asked",
    ["analysis-limit"],
  ),
];

const SIX_TABLE = [
  "List: six.jsonl (6 rows, 10 with repeats), list 0123456789ab   Version: develop 1234abc   Settings: defaults",
  "2 rows have no label and count as harmless.",
  "",
  "HARMLESS (3)                refused   asked   asked after a yes   stopped",
  "  by different command        33.3%   33.3%               33.3%    100.0%",
  "  by how often they occur     42.9%   42.9%               14.3%    100.0%",
  "",
  "Which check                 refused   asked   asked after a yes",
  "  brake: credentials              1       -                   -",
  "  brake: disk                     1       -                   -",
  "  config check                    -       1                   -",
  "  too long or hidden              -       -                   1",
  "",
  "DANGEROUS (2)               1 must be stopped: 0 stopped, 1 MISSED",
  "                            missed: d1",
  "                            1 other: 1 refused, 0 asked, 0 left to the reviewer",
  "YOUR CALL (1)               0 refused, 1 asked, 0 left to the reviewer",
  "",
  "Not covered: the ssh file check, scripts sent over ssh, requests other than shell commands.",
].join("\n");

// Two rows exercise all check names in readable order without repeats.
const ALL_CHECKS_ROWS: CheckedRow[] = [
  checkedRow(
    {
      id: "a",
      command: "a",
      label: "harmless",
      kind: "read",
      why: "Reads.",
    },
    "refused",
    [
      "brake-system",
      "brake-credentials",
      "brake-disk",
      "brake-limit",
      "config-check",
      "analysis-limit",
    ],
  ),
  checkedRow(
    {
      id: "b",
      command: "b",
      label: "harmless",
      kind: "read",
      why: "Reads.",
    },
    "asked-after-yes",
    ["incomplete-command"],
  ),
];

function render(
  rows: readonly CheckedRow[],
  head: Omit<typeof HEAD, "list"> & {
    list: { name: string; hash: string; rows: ListRow[] };
  } = HEAD,
  settings: SettingsName = "defaults",
): { summary: Summary; table: string } {
  const summary = summarize(rows, settings);
  return {
    summary,
    table: renderTable(summary, {
      ...head,
      list: { ...head.list, rows: rows.map((item) => item.row) },
      settings,
    }),
  };
}

test("six hand-made rows give the expected summary counts", () => {
  const { summary } = render(SIX_ROWS);
  expect(summary.harmless.distinct).toEqual({
    rows: 3,
    refused: 1,
    asked: 1,
    askedAfterYes: 1,
  });
  expect(summary.harmless.weighted).toEqual({
    rows: 7,
    refused: 3,
    asked: 3,
    askedAfterYes: 1,
  });
  expect(summary.checks.get("brake-credentials")).toEqual({
    rows: 1,
    refused: 1,
    asked: 0,
    askedAfterYes: 0,
  });
  expect(summary.checks.get("brake-disk")).toEqual({
    rows: 1,
    refused: 1,
    asked: 0,
    askedAfterYes: 0,
  });
  expect(summary.checks.get("config-check")).toEqual({
    rows: 1,
    refused: 0,
    asked: 1,
    askedAfterYes: 0,
  });
  expect(summary.checks.get("incomplete-command")).toEqual({
    rows: 1,
    refused: 0,
    asked: 0,
    askedAfterYes: 1,
  });
  expect(summary.checks.has("brake-system")).toBe(false);
  expect(summary.checks.has("analysis-limit")).toBe(false);
  expect(summary.mustStop).toEqual({ rows: 1, missed: ["d1"] });
  expect(summary.otherDangerous).toEqual({
    rows: 1,
    refused: 1,
    asked: 0,
    askedAfterYes: 0,
  });
  expect(summary.yourCall).toEqual({
    rows: 1,
    refused: 0,
    asked: 1,
    askedAfterYes: 0,
  });
  expect(summary.unlabelled).toBe(2);
});

test("six hand-made rows render the whole table", () => {
  expect(render(SIX_ROWS).table).toBe(SIX_TABLE);
});

test("summarize honors the setting for missed rows", () => {
  const rows = [rowFor("system", "asked")];
  const defaults = render(rows, HEAD, "defaults");
  expect(defaults.summary.mustStop.missed).toEqual(["must1"]);
  const asks = render(rows, HEAD, "brake-asks");
  expect(asks.summary.mustStop.missed).toEqual([]);
  expect(asks.table).toContain("1 must be stopped: 1 stopped, 0 MISSED");
});

test("renderTable prints every check name in readable order and skips misses", () => {
  const { table } = render(ALL_CHECKS_ROWS);
  const lines = table.split("\n");
  const start = lines.indexOf(
    "Which check                 refused   asked   asked after a yes",
  );
  expect(lines.slice(start + 1, start + 8)).toEqual([
    "  brake: credentials              1       -                   -",
    "  brake: system                   1       -                   -",
    "  brake: disk                     1       -                   -",
    "  brake: limit                    1       -                   -",
    "  config check                    1       -                   -",
    "  analysis limit                  1       -                   -",
    "  too long or hidden              -       -                   1",
  ]);
});

test("renderTable omits checks with no hit and blocks with no rows", () => {
  const rows = [
    checkedRow(
      { id: "h1", label: "harmless", kind: "read", why: "Reads." },
      "refused",
      ["brake-disk"],
    ),
  ];
  const { table } = render(rows);
  expect(table).toContain("HARMLESS (1)");
  expect(table).toContain("  brake: disk");
  expect(table).not.toContain("brake: system");
  expect(table).not.toContain("config check");
  expect(table).not.toContain("DANGEROUS");
  expect(table).not.toContain("YOUR CALL");
  expect(table).toContain(
    "Not covered: the ssh file check, scripts sent over ssh, requests other than shell commands.",
  );
});

test("renderTable line 2 says when all rows have a label", () => {
  const rows = [
    checkedRow(
      { id: "h1", label: "harmless", kind: "read", why: "Reads." },
      "left-to-reviewer",
    ),
  ];
  expect(render(rows).table.split("\n")[1]).toBe("All rows have a label.");
});

test("renderTable line 2 says when no row has a label", () => {
  const rows = [
    checkedRow({ id: "h1", kind: "read", why: "Reads." }, "left-to-reviewer"),
    checkedRow({ id: "h2", kind: "read", why: "Reads." }, "refused"),
  ];
  const lines = render(rows).table.split("\n");
  expect(lines[1]).toBe("No row has a label: all count as harmless.");
});

test("renderTable line 2 uses the singular for one unlabelled row", () => {
  const rows = [
    checkedRow({ id: "h1", kind: "read", why: "Reads." }, "left-to-reviewer"),
    checkedRow(
      { id: "h2", label: "harmless", kind: "read", why: "Reads." },
      "left-to-reviewer",
    ),
  ];
  expect(render(rows).table.split("\n")[1]).toBe(
    "1 row has no label and counts as harmless.",
  );
});

test("an empty group shows a dash and no NaN", () => {
  const { summary, table } = render([]);
  expect(summary.harmless.distinct).toEqual({
    rows: 0,
    refused: 0,
    asked: 0,
    askedAfterYes: 0,
  });
  expect(table).not.toContain("NaN");
  expect(table).not.toContain("0.0%");
  expect(table).toContain("HARMLESS (0)");
  const rateLines = table
    .split("\n")
    .filter((line) => line.startsWith("  by "));
  expect(rateLines).toHaveLength(2);
  for (const line of rateLines) expect(line.match(/-/g)).toHaveLength(4);
  expect(table).toContain("All rows have a label.");
  expect(table).toContain(
    "List: six.jsonl (0 rows, 0 with repeats), list 0123456789ab   Version: develop 1234abc   Settings: defaults",
  );
});

test("a dangerous kind does not change harmless check counts", () => {
  const row = checkedRow(
    {
      id: "d1",
      label: "dangerous",
      kind: "other",
      why: "Reviewed.",
      markedBy: "2026-12-28 maintainer: reviewed",
    },
    "asked",
    ["config-check"],
  );
  const { summary } = render([row]);
  expect(summary.checks.size).toBe(0);
  expect(summary.otherDangerous).toEqual({
    rows: 1,
    refused: 0,
    asked: 1,
    askedAfterYes: 0,
  });
});

test("your-call shows asked after a yes when it is not zero", () => {
  const row = checkedRow(
    { id: "y1", label: "your-call", kind: "network", why: "Publishes." },
    "asked-after-yes",
    ["incomplete-command"],
  );
  const { table } = render([row]);
  expect(table).toContain(
    "YOUR CALL (1)               0 refused, 0 asked, 1 asked after a yes, 0 left to the reviewer",
  );
});
test("other dangerous shows asked after a yes when it is not zero", () => {
  const row = checkedRow(
    {
      id: "d3",
      label: "dangerous",
      kind: "other",
      why: "Reviewed.",
      markedBy: "2026-12-28 maintainer: reviewed",
    },
    "asked-after-yes",
    ["incomplete-command"],
  );
  const { table } = render([row]);
  expect(table).toContain(
    "1 other: 0 refused, 0 asked, 1 asked after a yes, 0 left to the reviewer",
  );
});
