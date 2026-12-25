import { type CompareOptions, settingsFor } from "./args.ts";
import { compareLists, compareRuns, type ListChanges } from "./compare.ts";
import {
  type CompareSetting,
  printListWarnings,
  printSetting,
} from "./compare-output.ts";
import {
  loadForCompare,
  resolveVersions,
  type Versions,
} from "./compare-prepare.ts";
import type { SettingsName } from "./core.ts";
import { type GoneListChanges, goneListChanges } from "./gone-lists.ts";
import type { LoadedList } from "./list-loader.ts";
import { publicProblems } from "./public-problems.ts";
import {
  combinedLookup,
  messageOf,
  type Report,
  type RowLookup,
  rowLookup,
} from "./report.ts";
import { checkedRows, commandInputs, runSequential } from "./run-order.ts";
import { runVersion } from "./versions.ts";

async function collectCompare(
  loaded: LoadedList,
  versions: Versions,
  settingsList: readonly SettingsName[],
): Promise<{ results: CompareSetting[]; errors: string[] }> {
  const inputs = commandInputs(loaded.list.rows);
  const results: CompareSetting[] = [];
  const errors: string[] = [];
  await runSequential(settingsList, async (setting) => {
    try {
      const fromResults = await runVersion(versions.from, setting, inputs);
      const toResults = await runVersion(versions.to, setting, inputs);
      const beforeRows = checkedRows(loaded.list.rows, fromResults);
      const afterRows = checkedRows(loaded.list.rows, toResults);
      results.push({
        setting,
        beforeRows,
        afterRows,
        comparison: compareRuns(beforeRows, afterRows, setting),
      });
    } catch (error) {
      errors.push(messageOf(error));
    }
  });
  return { results, errors };
}

function printResults(
  loaded: LoadedList,
  versions: Versions,
  results: readonly CompareSetting[],
  show: boolean,
  lookup: RowLookup,
  report: Report,
): boolean {
  let missedPublic = false;
  for (const result of results) {
    const missed = printSetting(
      loaded.list,
      { from: versions.from.name, to: versions.to.name },
      result,
      show,
      lookup,
      report,
    );
    if (missed && loaded.isPublic) missedPublic = true;
  }
  return missedPublic;
}

async function compareOneList(
  listPath: string,
  options: CompareOptions,
  versions: Versions,
  settingsList: readonly SettingsName[],
  repoDir: string,
  report: Report,
): Promise<number> {
  const loadedResult = await loadForCompare(listPath, options, repoDir);
  if (!loadedResult.ok) {
    report.error(loadedResult.message);
    return 2;
  }
  const { loaded, older } = loadedResult;
  if (older.missing) report.out("No older list to compare with.");
  const { results, errors } = await collectCompare(
    loaded,
    versions,
    settingsList,
  );
  if (errors.length > 0) {
    for (const message of errors) {
      report.error(`${loaded.list.name}: ${message}`);
    }
    return 2;
  }
  const lookup = rowLookup(loaded.list.rows);
  const changes = compareLists(older.list, loaded.list);
  const problems = publicProblems(loaded.list);
  const missedPublic = printResults(
    loaded,
    versions,
    results,
    options.show,
    lookup,
    report,
  );
  printListWarnings(
    problems,
    changes,
    combinedLookup(older.list.rows, loaded.list.rows),
    options.show,
    report,
  );
  const failedPublic =
    loaded.isPublic &&
    (missedPublic || problems.length > 0 || changes.lostMarks.length > 0);
  return failedPublic ? 1 : 0;
}

export async function runCompare(
  options: CompareOptions,
  repoDir: string,
  report: Report,
): Promise<number> {
  const resolved = await resolveVersions(options, repoDir);
  if (typeof resolved === "string") {
    report.error(resolved);
    return 2;
  }
  let gone: GoneListChanges | undefined;
  let goneError: string | undefined;
  try {
    gone = await goneListChanges(options.from, repoDir);
  } catch (error) {
    goneError = messageOf(error);
  }
  let code = 0;
  if (goneError !== undefined) {
    report.error(goneError);
    code = 2;
  }
  const settingsList = settingsFor(options.settings);
  await runSequential(options.lists, async (listPath) => {
    const listCode = await compareOneList(
      listPath,
      options,
      resolved,
      settingsList,
      repoDir,
      report,
    );
    code = Math.max(code, listCode);
  });
  if (gone !== undefined) {
    const changes: ListChanges = {
      lostMarks: gone.lostMarks,
      unmarked: gone.unmarked,
      newMarks: [],
      relabelled: [],
    };
    printListWarnings([], changes, gone.rows, options.show, report);
    if (gone.lostMarks.length > 0) code = Math.max(code, 1);
  }
  return code;
}
