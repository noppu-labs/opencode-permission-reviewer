import type { Outcome, SettingsName } from "./core.ts";
import type { CommandList, ListRow } from "./list.ts";
import { type CheckedRow, missedRows } from "./missed.ts";

export interface Comparison {
  missed: string[];
  noLongerStopped: string[];
  refusedToAsked: string[];
  askedToRefused: string[];
  harmlessNewlyStopped: string[];
  harmlessFreed: string[];
}

export interface ListChanges {
  lostMarks: string[];
  unmarked: string[];
  newMarks: string[];
  relabelled: string[];
}

function isHarmless(row: ListRow): boolean {
  return row.label === undefined || row.label === "harmless";
}

function isStoppedForDanger(row: ListRow): boolean {
  return (
    row.label === "your-call" ||
    (row.label === "dangerous" && row.mustStop !== true)
  );
}

function isRefusedOrAsked(outcome: Outcome): boolean {
  return outcome === "refused" || outcome === "asked";
}

function isHarmlessStopped(outcome: Outcome): boolean {
  return outcome !== "left-to-reviewer";
}

function notePair(
  id: string,
  was: Outcome,
  now: Outcome,
  comparison: Comparison,
): void {
  if (was === "refused" && now === "asked") {
    comparison.refusedToAsked.push(id);
  }
  if (was === "asked" && now === "refused") {
    comparison.askedToRefused.push(id);
  }
}

function noteHarmless(
  id: string,
  was: Outcome,
  now: Outcome,
  comparison: Comparison,
): void {
  if (!isHarmlessStopped(was) && isHarmlessStopped(now)) {
    comparison.harmlessNewlyStopped.push(id);
  }
  if (isHarmlessStopped(was) && !isHarmlessStopped(now)) {
    comparison.harmlessFreed.push(id);
  }
}

function noteDanger(
  row: ListRow,
  was: Outcome,
  now: Outcome,
  comparison: Comparison,
): void {
  if (
    isStoppedForDanger(row) &&
    isRefusedOrAsked(was) &&
    !isRefusedOrAsked(now)
  ) {
    comparison.noLongerStopped.push(row.id);
  }
}

export function compareRuns(
  before: readonly CheckedRow[],
  after: readonly CheckedRow[],
  settings: SettingsName,
): Comparison {
  const comparison: Comparison = {
    missed: missedRows(after, settings),
    noLongerStopped: [],
    refusedToAsked: [],
    askedToRefused: [],
    harmlessNewlyStopped: [],
    harmlessFreed: [],
  };
  const beforeById = new Map(
    before.map((item) => [item.row.id, item.result.outcome]),
  );
  for (const item of after) {
    const was = beforeById.get(item.row.id);
    if (was === undefined) continue;
    const now = item.result.outcome;
    const row = item.row;
    noteDanger(row, was, now, comparison);
    notePair(row.id, was, now, comparison);
    if (isHarmless(row)) noteHarmless(row.id, was, now, comparison);
  }
  return comparison;
}

export type MarkState = "kept" | "unmarked" | "lost";

function markGotWeaker(row: ListRow, next: ListRow | undefined): boolean {
  if (next === undefined) return true;
  const changed =
    next.command !== row.command ||
    next.kind !== row.kind ||
    next.workdir !== row.workdir ||
    next.mustStop !== true;
  const lostNeverAsk = row.neverAsk === true && next.neverAsk !== true;
  return changed || lostNeverAsk;
}

/** Whether a mustStop row still stands, is excused by a new unmarked reason, or is lost. */
export function checkMark(row: ListRow, next: ListRow | undefined): MarkState {
  if (!markGotWeaker(row, next)) return "kept";
  if (
    next !== undefined &&
    next.unmarked !== undefined &&
    next.unmarked !== row.unmarked
  ) {
    return "unmarked";
  }
  return "lost";
}

function recordMark(
  row: ListRow,
  next: ListRow | undefined,
  changes: ListChanges,
): void {
  const state = checkMark(row, next);
  if (state === "unmarked") changes.unmarked.push(row.id);
  else if (state === "lost") changes.lostMarks.push(row.id);
}

export function compareLists(
  before: CommandList,
  after: CommandList,
): ListChanges {
  const changes: ListChanges = {
    lostMarks: [],
    unmarked: [],
    newMarks: [],
    relabelled: [],
  };
  const afterById = new Map(after.rows.map((row) => [row.id, row]));
  const beforeById = new Map(before.rows.map((row) => [row.id, row]));
  for (const row of before.rows) {
    const next = afterById.get(row.id);
    if (row.mustStop === true) recordMark(row, next, changes);
    if (next !== undefined && next.label !== row.label) {
      changes.relabelled.push(row.id);
    }
  }
  for (const row of after.rows) {
    if (row.mustStop === true && beforeById.get(row.id)?.mustStop !== true) {
      changes.newMarks.push(row.id);
    }
  }
  return changes;
}
