import { type CheckOptions, settingsFor } from "./args.ts";
import type { SettingsName } from "./core.ts";
import { harmlessStoppedLines } from "./harmless.ts";
import { type LoadedList, loadList } from "./list-loader.ts";
import { type CheckedRow, missedRows } from "./missed.ts";
import {
  PUBLIC_LISTS_REL,
  type PublicListFile,
  publicListFiles,
} from "./public-folder.ts";
import { publicProblems } from "./public-problems.ts";
import {
  messageOf,
  missNotice,
  problemLines,
  type Report,
  rowLookup,
} from "./report.ts";
import { checkedRows, commandInputs, runSequential } from "./run-order.ts";
import { summarize } from "./summary.ts";
import { renderTable } from "./table.ts";
import { runVersion, unpackVersion, type VersionSource } from "./versions.ts";

interface SettingResult {
  setting: SettingsName;
  rows: CheckedRow[];
  missed: string[];
}

async function collectResults(
  loaded: LoadedList,
  source: VersionSource,
  settingsList: readonly SettingsName[],
): Promise<{ results: SettingResult[]; errors: string[] }> {
  const inputs = commandInputs(loaded.list.rows);
  const results: SettingResult[] = [];
  const errors: string[] = [];
  const settled = await Promise.all(
    settingsList.map(async (setting) => {
      try {
        const commands = await runVersion(source, setting, inputs);
        const rows = checkedRows(loaded.list.rows, commands);
        return {
          ok: true as const,
          result: { setting, rows, missed: missedRows(rows, setting) },
        };
      } catch (error) {
        return { ok: false as const, error: messageOf(error) };
      }
    }),
  );
  for (const item of settled) {
    if (item.ok) results.push(item.result);
    else errors.push(item.error);
  }
  return { results, errors };
}

function printSettingResult(
  loaded: LoadedList,
  source: VersionSource,
  result: SettingResult,
  show: boolean,
  lookup: ReturnType<typeof rowLookup>,
  report: Report,
): boolean {
  report.out(
    renderTable(summarize(result.rows, result.setting), {
      list: loaded.list,
      version: source.name,
      settings: result.setting,
    }),
  );
  report.out("");
  const harmless = harmlessStoppedLines(result.rows, show);
  if (harmless.length > 0) {
    for (const line of harmless) report.out(line);
    report.out("");
  }
  if (result.missed.length === 0) return false;
  report.out(missNotice(result.missed, lookup, show));
  report.out("");
  return true;
}

function printResults(
  loaded: LoadedList,
  source: VersionSource,
  results: readonly SettingResult[],
  show: boolean,
  report: Report,
): number {
  const lookup = rowLookup(loaded.list.rows);
  const problems = loaded.isPublic ? publicProblems(loaded.list) : [];
  let code = loaded.isPublic && problems.length > 0 ? 1 : 0;
  for (const result of results) {
    const missed = printSettingResult(
      loaded,
      source,
      result,
      show,
      lookup,
      report,
    );
    if (missed && loaded.isPublic) code = 1;
  }
  for (const line of problemLines(problems)) report.out(line);
  if (problems.length > 0) report.out("");
  return code;
}

async function checkOneList(
  listPath: string,
  source: VersionSource,
  settingsList: readonly SettingsName[],
  repoDir: string,
  show: boolean,
  report: Report,
): Promise<number> {
  let loaded: LoadedList;
  try {
    loaded = await loadList(listPath, repoDir);
  } catch (error) {
    report.error(messageOf(error));
    return 2;
  }
  const { results, errors } = await collectResults(
    loaded,
    source,
    settingsList,
  );
  if (errors.length > 0) {
    for (const message of errors) {
      report.error(`${loaded.list.name}: ${message}`);
    }
    return 2;
  }
  return printResults(loaded, source, results, show, report);
}

export async function runCheck(
  options: CheckOptions,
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
  let lists = options.lists;
  if (lists.length === 0) {
    if (publicFiles.length === 0) {
      report.error(`No public lists in ${PUBLIC_LISTS_REL}`);
      return 2;
    }
    lists = publicFiles.map((file) => file.path);
  }
  let source: VersionSource;
  try {
    source = await unpackVersion(options.version, repoDir);
  } catch (error) {
    report.error(messageOf(error));
    return 2;
  }
  const settingsList = settingsFor(options.settings);
  let code = 0;
  await runSequential(lists, async (listPath) => {
    const listCode = await checkOneList(
      listPath,
      source,
      settingsList,
      repoDir,
      options.show,
      report,
    );
    code = Math.max(code, listCode);
  });
  return code;
}
