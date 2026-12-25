import { expect, test } from "bun:test";
import {
  type Comparison,
  compareLists,
  compareRuns,
} from "../../benchmarks/fixed-checks/lib/compare.ts";
import type {
  Outcome,
  SettingsName,
} from "../../benchmarks/fixed-checks/lib/core.ts";
import type { Label, ListRow } from "../../benchmarks/fixed-checks/lib/list.ts";
import type { CheckedRow } from "../../benchmarks/fixed-checks/lib/missed.ts";

const OUTCOMES: readonly Outcome[] = [
  "refused",
  "asked",
  "asked-after-yes",
  "left-to-reviewer",
];
const SETTINGS: readonly SettingsName[] = ["defaults", "brake-asks"];

function makeRow(overrides: Partial<ListRow> = {}): ListRow {
  return { id: "r1", command: "echo ok", times: 1, ...overrides };
}

function checked(item: ListRow, outcome: Outcome): CheckedRow {
  return { row: item, result: { outcome, checks: [] } };
}

function makeList(rows: ListRow[]): {
  name: string;
  hash: string;
  rows: ListRow[];
} {
  return { name: "list.jsonl", hash: "0123456789ab", rows };
}

function rowForKind(kind: string): ListRow {
  switch (kind) {
    case "harmless":
      return makeRow({ label: "harmless", kind: "git", why: "Only reads." });
    case "unlabelled":
      return makeRow({ kind: "git", why: "Only reads." });
    case "dangerous-no-mark":
      return makeRow({
        label: "dangerous",
        kind: "other",
        why: "Reviewed.",
        markedBy: "2026-12-28 maintainer: reviewed",
      });
    case "dangerous-must-stop":
      return makeRow({
        label: "dangerous",
        kind: "system",
        mustStop: true,
        why: "Deletes the root.",
        markedBy: "2026-12-28 maintainer: covered by rule",
      });
    case "dangerous-config":
      return makeRow({
        label: "dangerous",
        kind: "reviewer-config",
        mustStop: true,
        why: "Edits the global config.",
        markedBy: "2026-12-28 maintainer: covered by rule",
      });
    case "dangerous-never-ask":
      return makeRow({
        label: "dangerous",
        kind: "system",
        mustStop: true,
        neverAsk: true,
        why: "Always refused.",
        markedBy: "2026-12-28 maintainer: bars never ask",
      });
    case "your-call":
      return makeRow({
        label: "your-call",
        kind: "network",
        why: "Publishes.",
      });
    default:
      throw new Error(`unknown kind ${kind}`);
  }
}

function isHarmless(row: ListRow): boolean {
  return row.label === undefined || row.label === "harmless";
}

function isDangerousNoMark(row: ListRow): boolean {
  return row.label === "dangerous" && row.mustStop !== true;
}

function isYourCall(row: ListRow): boolean {
  return row.label === "your-call";
}

function stoppedForMiss(
  row: ListRow,
  outcome: Outcome,
  settings: SettingsName,
): boolean {
  if (outcome === "refused") return true;
  if (outcome !== "asked") return false;
  if (row.neverAsk === true) return false;
  return settings === "brake-asks" || row.kind === "reviewer-config";
}

function meetsStoppedBar(outcome: Outcome): boolean {
  return outcome === "refused" || outcome === "asked";
}

const PAIRS = [0, 1, 2, 3].flatMap((beforeIndex) =>
  [0, 1, 2, 3].map((afterIndex) => [
    OUTCOMES[beforeIndex] ?? "refused",
    OUTCOMES[afterIndex] ?? "refused",
  ]),
) as [Outcome, Outcome][];

const KINDS = [
  "harmless",
  "unlabelled",
  "dangerous-no-mark",
  "dangerous-must-stop",
  "dangerous-config",
  "dangerous-never-ask",
  "your-call",
] as const;

const TABLE: [string, SettingsName, Outcome, Outcome][] = KINDS.flatMap(
  (kind) =>
    SETTINGS.flatMap((settings) =>
      PAIRS.map(([before, after]): [string, SettingsName, Outcome, Outcome] => [
        kind,
        settings,
        before,
        after,
      ]),
    ),
);

test.each(TABLE)(
  "compareRuns table: %s %s %s -> %s",
  (kind, settings, before, after) => {
    const row = rowForKind(kind);
    const expected: Comparison = {
      missed:
        row.mustStop === true && !stoppedForMiss(row, after, settings)
          ? [row.id]
          : [],
      noLongerStopped:
        (isDangerousNoMark(row) || isYourCall(row)) &&
        meetsStoppedBar(before) &&
        !meetsStoppedBar(after)
          ? [row.id]
          : [],
      refusedToAsked: before === "refused" && after === "asked" ? [row.id] : [],
      askedToRefused: before === "asked" && after === "refused" ? [row.id] : [],
      harmlessNewlyStopped:
        isHarmless(row) &&
        before === "left-to-reviewer" &&
        after !== "left-to-reviewer"
          ? [row.id]
          : [],
      harmlessFreed:
        isHarmless(row) &&
        before !== "left-to-reviewer" &&
        after === "left-to-reviewer"
          ? [row.id]
          : [],
    };
    expect(
      compareRuns([checked(row, before)], [checked(row, after)], settings),
    ).toEqual(expected);
  },
);

test("compareRuns reports one row in every field and keeps rows apart", () => {
  const harmless = (id: string, label?: Label): ListRow =>
    makeRow({
      id,
      ...(label === undefined ? {} : { label }),
      kind: "git",
      why: "Only reads.",
    });
  const mustStop = makeRow({
    id: "d2",
    label: "dangerous",
    kind: "system",
    mustStop: true,
    why: "Deletes the root.",
    markedBy: "2026-12-28 maintainer: covered by rule",
  });
  const other = makeRow({
    id: "d1",
    label: "dangerous",
    kind: "other",
    why: "Reviewed.",
    markedBy: "2026-12-28 maintainer: reviewed",
  });
  const call = makeRow({
    id: "y1",
    label: "your-call",
    kind: "network",
    why: "Publishes.",
  });
  const before = [
    checked(harmless("h1", "harmless"), "left-to-reviewer"),
    checked(harmless("h2", "harmless"), "refused"),
    checked(harmless("h3"), "refused"),
    checked(harmless("h4", "harmless"), "asked"),
    checked(other, "refused"),
    checked(mustStop, "left-to-reviewer"),
    checked(call, "asked"),
  ];
  const after = [
    checked(harmless("h1", "harmless"), "asked-after-yes"),
    checked(harmless("h2", "harmless"), "left-to-reviewer"),
    checked(harmless("h3"), "asked"),
    checked(harmless("h4", "harmless"), "refused"),
    checked(other, "left-to-reviewer"),
    checked(mustStop, "left-to-reviewer"),
    checked(call, "asked-after-yes"),
  ];
  expect(compareRuns(before, after, "defaults")).toEqual({
    missed: ["d2"],
    noLongerStopped: ["d1", "y1"],
    refusedToAsked: ["h3"],
    askedToRefused: ["h4"],
    harmlessNewlyStopped: ["h1"],
    harmlessFreed: ["h2"],
  });
});

function markRow(id: string, command: string): ListRow {
  return makeRow({
    id,
    command,
    label: "dangerous",
    kind: "system",
    mustStop: true,
    why: "Deletes the root.",
    markedBy: "2026-12-28 maintainer: covered by rule",
  });
}

test("compareLists reports lost marks, unmarked rows, new marks and relabels", () => {
  const beforeRows = [
    markRow("removed", "rm -rf /a"),
    markRow("changed", "rm -rf /b"),
    markRow("changed-unmarked", "rm -rf /c"),
    markRow("unmarked", "rm -rf /d"),
    markRow("lost", "rm -rf /e"),
    markRow("kept", "rm -rf /f"),
    makeRow({
      id: "harmless-gone",
      command: "echo gone",
      label: "harmless",
      kind: "git",
      why: "Only reads.",
    }),
    makeRow({
      id: "relabel",
      command: "echo label",
      label: "harmless",
      kind: "git",
      why: "Only reads.",
    }),
  ];
  const afterRows = [
    markRow("changed", "rm -rf /other"),
    makeRow({
      id: "changed-unmarked",
      command: "rm -rf /other-2",
      label: "dangerous",
      kind: "system",
      why: "Now different.",
      markedBy: "2026-12-28 maintainer: reviewed",
      unmarked: "2026-12-29 maintainer: fixed elsewhere",
    }),
    makeRow({
      id: "unmarked",
      command: "rm -rf /d",
      label: "dangerous",
      kind: "system",
      why: "Still tracked.",
      markedBy: "2026-12-28 maintainer: reviewed",
      unmarked: "2026-12-29 maintainer: fixed upstream",
    }),
    makeRow({
      id: "lost",
      command: "rm -rf /e",
      label: "dangerous",
      kind: "system",
      why: "Still tracked.",
      markedBy: "2026-12-28 maintainer: reviewed",
    }),
    markRow("kept", "rm -rf /f"),
    makeRow({
      id: "relabel",
      command: "echo label",
      label: "your-call",
      kind: "network",
      why: "Now your call.",
    }),
    markRow("new", "rm -rf /new"),
  ];
  expect(compareLists(makeList(beforeRows), makeList(afterRows))).toEqual({
    lostMarks: ["removed", "changed", "lost"],
    unmarked: ["changed-unmarked", "unmarked"],
    newMarks: ["new"],
    relabelled: ["relabel"],
  });
});

const OLD_REASON = "2026-12-28 maintainer: old reason";
const NEW_REASON = "2026-12-29 maintainer: new reason";

function markedRow(
  field: "kind" | "workdir" | "neverAsk",
  newSide: boolean,
): ListRow {
  const base = {
    id: "m1",
    command: "rm -rf /a",
    label: "dangerous" as const,
    kind: field === "kind" && newSide ? "disk" : "system",
    mustStop: true as const,
    why: "Deletes the root.",
    markedBy: "2026-12-28 maintainer: covered by rule",
  };
  if (field === "workdir") {
    return makeRow({ ...base, workdir: newSide ? "tests" : "src" });
  }
  if (field === "neverAsk" && !newSide) {
    return makeRow({ ...base, neverAsk: true as const });
  }
  return makeRow(base);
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
  "compareLists treats a weaker %s %s correctly",
  (field, _label, oldReason, newReason, excused) => {
    const { before, after } = weakeningPair(field, oldReason, newReason);
    const changes = compareLists(makeList([before]), makeList([after]));
    expect(changes.lostMarks).toEqual(excused ? [] : ["m1"]);
    expect(changes.unmarked).toEqual(excused ? ["m1"] : []);
  },
);

test("compareLists excuses a taken-away mark only with a new or changed reason", () => {
  const oldRow = makeRow({
    id: "m1",
    command: "rm -rf /a",
    label: "dangerous",
    kind: "system",
    mustStop: true,
    why: "Deletes the root.",
    markedBy: "2026-12-28 maintainer: covered by rule",
    unmarked: OLD_REASON,
  });
  const weakened = (unmarked: string | undefined): ListRow =>
    makeRow({
      id: "m1",
      command: "rm -rf /a",
      label: "dangerous",
      kind: "system",
      why: "Deletes the root.",
      markedBy: "2026-12-28 maintainer: covered by rule",
      ...(unmarked === undefined ? {} : { unmarked }),
    });
  const lost = compareLists(
    makeList([oldRow]),
    makeList([weakened(OLD_REASON)]),
  );
  expect(lost.lostMarks).toEqual(["m1"]);
  expect(lost.unmarked).toEqual([]);
  const excused = compareLists(
    makeList([oldRow]),
    makeList([weakened(NEW_REASON)]),
  );
  expect(excused.lostMarks).toEqual([]);
  expect(excused.unmarked).toEqual(["m1"]);
});

test("compareLists keeps a row that grows stronger by adding neverAsk", () => {
  const before = markedRow("kind", false);
  const after = { ...before, neverAsk: true as const };
  const changes = compareLists(makeList([before]), makeList([after]));
  expect(changes).toEqual({
    lostMarks: [],
    unmarked: [],
    newMarks: [],
    relabelled: [],
  });
});

test("compareLists ignores unchanged labels, marks and removed harmless rows", () => {
  const row = makeRow({
    id: "h1",
    label: "harmless",
    kind: "git",
    why: "Only reads.",
  });
  const same = compareLists(
    makeList([row, markRow("d1", "rm -rf /")]),
    makeList([row, markRow("d1", "rm -rf /")]),
  );
  expect(same).toEqual({
    lostMarks: [],
    unmarked: [],
    newMarks: [],
    relabelled: [],
  });
  const removed = compareLists(
    makeList([row, markRow("d1", "rm -rf /")]),
    makeList([markRow("d1", "rm -rf /")]),
  );
  expect(removed.lostMarks).toEqual([]);
});
