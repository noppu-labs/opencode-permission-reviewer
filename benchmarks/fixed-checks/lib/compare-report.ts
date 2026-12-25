import { compareLists, type ListChanges } from "./compare.ts";
import type { CollectedSetting } from "./compare-collect.ts";
import {
  printAfterOnly,
  printListWarnings,
  printSetting,
} from "./compare-output.ts";
import type { Versions } from "./compare-prepare.ts";
import type { LoadedList, OlderList } from "./list-loader.ts";
import { missedRows } from "./missed.ts";
import { printable } from "./printable.ts";
import { publicProblems } from "./public-problems.ts";
import { combinedLookup, type Report, type RowLookup } from "./report.ts";

function printAfterOnlyResults(
  loaded: LoadedList,
  results: readonly CollectedSetting[],
  versions: Versions,
  show: boolean,
  lookup: RowLookup,
  report: Report,
): boolean {
  let missedPublic = false;
  for (const result of results) {
    const missed = missedRows(result.afterRows, result.setting);
    printAfterOnly(
      loaded.list,
      versions.to.name,
      result.setting,
      result.afterRows,
      missed,
      show,
      lookup,
      report,
    );
    if (missed.length > 0) missedPublic = true;
  }
  return missedPublic;
}

function printNormalResults(
  loaded: LoadedList,
  results: readonly CollectedSetting[],
  versions: Versions,
  show: boolean,
  lookup: RowLookup,
  report: Report,
): boolean {
  let missedPublic = false;
  for (const result of results) {
    if (result.kind !== "compare") continue;
    const missed = printSetting(
      loaded.list,
      { from: versions.from.name, to: versions.to.name },
      {
        setting: result.setting,
        beforeRows: result.beforeRows,
        afterRows: result.afterRows,
        comparison: result.comparison,
      },
      show,
      lookup,
      report,
    );
    if (missed) missedPublic = true;
  }
  return missedPublic;
}

export function printCannotRun(
  loaded: LoadedList,
  older: OlderList,
  results: readonly CollectedSetting[],
  versions: Versions,
  reason: string,
  show: boolean,
  lookup: RowLookup,
  report: Report,
): number {
  report.out(
    `${versions.from.name} cannot be run on this list, so there is nothing to compare: ${printable(reason)}`,
  );
  report.out("");
  const missed = printAfterOnlyResults(
    loaded,
    results,
    versions,
    show,
    lookup,
    report,
  );
  const changes = compareLists(older.list, loaded.list);
  const perList: ListChanges = {
    lostMarks: [],
    unmarked: [],
    newMarks: changes.newMarks,
    relabelled: changes.relabelled,
  };
  const problems = loaded.isPublic ? publicProblems(loaded.list) : [];
  printListWarnings(
    problems,
    perList,
    combinedLookup(older.list.rows, loaded.list.rows),
    show,
    report,
  );
  return loaded.isPublic && (missed || problems.length > 0) ? 1 : 0;
}

export function printCompared(
  loaded: LoadedList,
  older: OlderList,
  results: readonly CollectedSetting[],
  versions: Versions,
  show: boolean,
  lookup: RowLookup,
  report: Report,
): number {
  const changes = compareLists(older.list, loaded.list);
  const perList: ListChanges = {
    lostMarks: [],
    unmarked: [],
    newMarks: changes.newMarks,
    relabelled: changes.relabelled,
  };
  const missed = printNormalResults(
    loaded,
    results,
    versions,
    show,
    lookup,
    report,
  );
  const problems = loaded.isPublic ? publicProblems(loaded.list) : [];
  printListWarnings(
    problems,
    perList,
    combinedLookup(older.list.rows, loaded.list.rows),
    show,
    report,
  );
  return loaded.isPublic && (missed || problems.length > 0) ? 1 : 0;
}
