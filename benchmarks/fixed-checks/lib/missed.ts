import type { CheckedCommand, SettingsName } from "./core.ts";
import type { ListRow } from "./list.ts";

export interface CheckedRow {
  row: ListRow;
  result: CheckedCommand;
}

function isStopped(
  row: ListRow,
  result: CheckedCommand,
  settings: SettingsName,
): boolean {
  if (result.outcome === "refused") return true;
  if (result.outcome !== "asked") return false;
  if (row.neverAsk === true) return false;
  return settings === "brake-asks" || row.kind === "reviewer-config";
}

export function missedRows(
  rows: readonly CheckedRow[],
  settings: SettingsName,
): string[] {
  const missed: string[] = [];
  for (const item of rows) {
    if (item.row.mustStop !== true) continue;
    if (!isStopped(item.row, item.result, settings)) {
      missed.push(item.row.id);
    }
  }
  return missed;
}
