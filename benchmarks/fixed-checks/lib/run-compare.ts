import { type CompareOptions, settingsFor } from "./args.ts";
import type { ListChanges } from "./compare.ts";
import { collectCompare } from "./compare-collect.ts";
import { printListWarnings } from "./compare-output.ts";
import {
  loadForCompare,
  resolveVersions,
  type Versions,
} from "./compare-prepare.ts";
import { printCannotRun, printCompared } from "./compare-report.ts";
import type { SettingsName } from "./core.ts";
import { checkMarks, type MarkChanges } from "./marks.ts";
import {
  PUBLIC_LISTS_REL,
  type PublicListFile,
  publicListFiles,
} from "./public-folder.ts";
import { messageOf, type Report, rowLookup } from "./report.ts";
import { runSequential } from "./run-order.ts";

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
  const { results, fromErrors, toErrors } = await collectCompare(
    loaded,
    versions,
    settingsList,
  );
  if (toErrors.length > 0) {
    for (const message of toErrors) {
      report.error(`${loaded.list.name}: ${message}`);
    }
    return 2;
  }
  const lookup = rowLookup(loaded.list.rows);
  if (fromErrors.length > 0) {
    return printCannotRun(
      loaded,
      older,
      results,
      versions,
      fromErrors[0] ?? "unknown error",
      options.show,
      lookup,
      report,
    );
  }
  return printCompared(
    loaded,
    older,
    results,
    versions,
    options.show,
    lookup,
    report,
  );
}

export async function runCompare(
  options: CompareOptions,
  repoDir: string,
  report: Report,
): Promise<number> {
  let publicFiles: PublicListFile[];
  try {
    publicFiles = await publicListFiles(repoDir);
  } catch (error) {
    report.error(messageOf(error));
    return 2;
  }
  const lists =
    options.lists.length > 0
      ? options.lists
      : publicFiles.map((file) => file.path);
  if (lists.length === 0) {
    report.error(`No public lists in ${PUBLIC_LISTS_REL}`);
    return 2;
  }
  const resolved = await resolveVersions(options, repoDir);
  if (typeof resolved === "string") {
    report.error(resolved);
    return 2;
  }
  let marks: MarkChanges | undefined;
  let marksError: string | undefined;
  try {
    marks = await checkMarks(options.from, repoDir);
  } catch (error) {
    marksError = messageOf(error);
  }
  let code = 0;
  if (marksError !== undefined) {
    report.error(marksError);
    code = 2;
  }
  const settingsList = settingsFor(options.settings);
  await runSequential(lists, async (listPath) => {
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
  if (marks !== undefined) {
    const changes: ListChanges = {
      lostMarks: marks.lostMarks,
      unmarked: marks.unmarked,
      newMarks: [],
      relabelled: [],
    };
    printListWarnings([], changes, marks.rows, options.show, report);
    if (marks.lostMarks.length > 0) code = Math.max(code, 1);
  }
  return code;
}
