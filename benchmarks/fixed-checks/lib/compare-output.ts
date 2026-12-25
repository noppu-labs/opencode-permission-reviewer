import type { ListChanges } from "./compare.ts";
import type { CollectedSetting } from "./compare-collect.ts";
import type { SettingsName } from "./core.ts";
import type { CommandList } from "./list.ts";
import type { CheckedRow } from "./missed.ts";
import {
  comparisonLines,
  describeIds,
  listChangeLines,
  missNotice,
  problemLines,
  type Report,
  type RowLookup,
} from "./report.ts";
import { summarize } from "./summary.ts";
import { renderTable } from "./table.ts";

export type CompareSetting = Omit<
  Extract<CollectedSetting, { kind: "compare" }>,
  "kind"
>;

export interface VersionNames {
  from: string;
  to: string;
}

function newlyStoppedDangerous(
  before: readonly CheckedRow[],
  after: readonly CheckedRow[],
): string[] {
  const wasStopped = new Map(
    before.map((item) => [
      item.row.id,
      item.result.outcome === "refused" || item.result.outcome === "asked",
    ]),
  );
  const ids: string[] = [];
  for (const item of after) {
    if (item.row.label !== "dangerous") continue;
    const was = wasStopped.get(item.row.id);
    const is =
      item.result.outcome === "refused" || item.result.outcome === "asked";
    if (was === false && is) ids.push(item.row.id);
  }
  return ids;
}

export function printSetting(
  list: CommandList,
  names: VersionNames,
  result: CompareSetting,
  show: boolean,
  lookup: RowLookup,
  report: Report,
): boolean {
  report.out(
    renderTable(summarize(result.beforeRows, result.setting), {
      list,
      version: names.from,
      settings: result.setting,
    }),
  );
  report.out("");
  report.out(
    renderTable(summarize(result.afterRows, result.setting), {
      list,
      version: names.to,
      settings: result.setting,
    }),
  );
  report.out("");
  if (result.comparison.missed.length > 0) {
    report.out(missNotice(result.comparison.missed, lookup, show));
    report.out("");
  }
  const lines = comparisonLines(result.comparison, lookup, show);
  for (const line of lines) report.out(line);
  if (lines.length > 0) report.out("");
  if (show) {
    const newly = newlyStoppedDangerous(result.beforeRows, result.afterRows);
    if (newly.length > 0) {
      report.out(
        `Newly stopped dangerous: ${describeIds(newly, lookup, true)}`,
      );
      report.out("");
    }
  }
  return result.comparison.missed.length > 0;
}

export function printListWarnings(
  problems: readonly string[],
  changes: ListChanges,
  rows: RowLookup,
  show: boolean,
  report: Report,
): void {
  const problemsText = problemLines(problems);
  if (problemsText.length > 0) {
    for (const line of problemsText) report.out(line);
    report.out("");
  }
  const changeLines = listChangeLines(changes, rows, show);
  if (changeLines.length > 0) {
    report.out("List changes:");
    for (const line of changeLines) report.out(line);
    report.out("");
  }
}
export function printAfterOnly(
  list: CommandList,
  versionName: string,
  setting: SettingsName,
  afterRows: readonly CheckedRow[],
  missed: readonly string[],
  show: boolean,
  lookup: RowLookup,
  report: Report,
): void {
  report.out(
    renderTable(summarize([...afterRows], setting), {
      list,
      version: versionName,
      settings: setting,
    }),
  );
  report.out("");
  if (missed.length > 0) {
    report.out(missNotice(missed, lookup, show));
    report.out("");
  }
}
