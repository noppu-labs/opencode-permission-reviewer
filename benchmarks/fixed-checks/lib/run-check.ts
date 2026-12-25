import { type CheckOptions, settingsFor } from "./args.ts";
import type { SettingsName } from "./core.ts";
import { type LoadedList, loadList } from "./list-loader.ts";
import { type CheckedRow, missedRows } from "./missed.ts";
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
  await runSequential(settingsList, async (setting) => {
    try {
      const commands = await runVersion(source, setting, inputs);
      const rows = checkedRows(loaded.list.rows, commands);
      results.push({ setting, rows, missed: missedRows(rows, setting) });
    } catch (error) {
      errors.push(messageOf(error));
    }
  });
  return { results, errors };
}

function printResults(
  loaded: LoadedList,
  source: VersionSource,
  results: readonly SettingResult[],
  show: boolean,
  report: Report,
): number {
  const lookup = rowLookup(loaded.list.rows);
  const problems = publicProblems(loaded.list);
  let code = loaded.isPublic && problems.length > 0 ? 1 : 0;
  for (const result of results) {
    report.out(
      renderTable(summarize(result.rows, result.setting), {
        list: loaded.list,
        version: source.name,
        settings: result.setting,
      }),
    );
    report.out("");
    if (result.missed.length > 0) {
      report.out(missNotice(result.missed, lookup, show));
      report.out("");
      if (loaded.isPublic) code = 1;
    }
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
  let source: VersionSource;
  try {
    source = await unpackVersion(options.version, repoDir);
  } catch (error) {
    report.error(messageOf(error));
    return 2;
  }
  const settingsList = settingsFor(options.settings);
  let code = 0;
  await runSequential(options.lists, async (listPath) => {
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
