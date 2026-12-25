import type { CheckName, Outcome, SettingsName } from "./core.ts";
import { type CheckedRow, missedRows } from "./missed.ts";

export interface Rate {
  rows: number;
  refused: number;
  asked: number;
  askedAfterYes: number;
}

export interface Summary {
  harmless: { distinct: Rate; weighted: Rate };
  checks: Map<CheckName, Rate>;
  mustStop: { rows: number; missed: string[] };
  otherDangerous: Rate;
  yourCall: Rate;
  unlabelled: number;
}

function emptyRate(): Rate {
  return { rows: 0, refused: 0, asked: 0, askedAfterYes: 0 };
}

function add(rate: Rate, weight: number, outcome: Outcome): void {
  rate.rows += weight;
  if (outcome === "refused") rate.refused += weight;
  else if (outcome === "asked") rate.asked += weight;
  else if (outcome === "asked-after-yes") rate.askedAfterYes += weight;
}

function addCheck(
  checks: Map<CheckName, Rate>,
  check: CheckName,
  outcome: Outcome,
): void {
  const rate = checks.get(check) ?? emptyRate();
  add(rate, 1, outcome);
  checks.set(check, rate);
}

function addHarmless(
  item: CheckedRow,
  distinct: Rate,
  weighted: Rate,
  checks: Map<CheckName, Rate>,
): void {
  const { row, result } = item;
  add(distinct, 1, result.outcome);
  add(weighted, row.times, result.outcome);
  for (const check of result.checks) addCheck(checks, check, result.outcome);
}

function addDangerous(
  item: CheckedRow,
  otherDangerous: Rate,
  mustStopRows: number,
): number {
  if (item.row.mustStop === true) return mustStopRows + 1;
  add(otherDangerous, 1, item.result.outcome);
  return mustStopRows;
}

export function summarize(
  rows: readonly CheckedRow[],
  settings: SettingsName,
): Summary {
  const distinct = emptyRate();
  const weighted = emptyRate();
  const checks = new Map<CheckName, Rate>();
  const otherDangerous = emptyRate();
  const yourCall = emptyRate();
  let unlabelled = 0;
  let mustStopRows = 0;
  for (const item of rows) {
    const label = item.row.label;
    if (label === undefined) unlabelled += 1;
    if (label === undefined || label === "harmless") {
      addHarmless(item, distinct, weighted, checks);
    } else if (label === "dangerous") {
      mustStopRows = addDangerous(item, otherDangerous, mustStopRows);
    } else {
      add(yourCall, 1, item.result.outcome);
    }
  }
  return {
    harmless: { distinct, weighted },
    checks,
    mustStop: { rows: mustStopRows, missed: missedRows(rows, settings) },
    otherDangerous,
    yourCall,
    unlabelled,
  };
}
