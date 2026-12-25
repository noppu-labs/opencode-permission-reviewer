import { type Comparison, compareRuns } from "./compare.ts";
import type { Versions } from "./compare-prepare.ts";
import type { SettingsName } from "./core.ts";
import type { LoadedList } from "./list-loader.ts";
import type { CheckedRow } from "./missed.ts";
import { messageOf } from "./report.ts";
import { checkedRows, commandInputs, runSequential } from "./run-order.ts";
import { runVersion } from "./versions.ts";

export type CollectedSetting =
  | {
      kind: "compare";
      setting: SettingsName;
      beforeRows: CheckedRow[];
      afterRows: CheckedRow[];
      comparison: Comparison;
    }
  | { kind: "after"; setting: SettingsName; afterRows: CheckedRow[] };

function reasonOf(error: unknown, name: string): string {
  const text = messageOf(error).replace(/\s+/g, " ").trim();
  const prefix = `${name}: `;
  return text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

export async function collectCompare(
  loaded: LoadedList,
  versions: Versions,
  settingsList: readonly SettingsName[],
): Promise<{
  results: CollectedSetting[];
  fromErrors: string[];
  toErrors: string[];
}> {
  const inputs = commandInputs(loaded.list.rows);
  const results: CollectedSetting[] = [];
  const fromErrors: string[] = [];
  const toErrors: string[] = [];
  await runSequential(settingsList, async (setting) => {
    const [fromOutcome, toOutcome] = await Promise.all([
      runVersion(versions.from, setting, inputs).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
      runVersion(versions.to, setting, inputs).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
    ]);
    if (!toOutcome.ok) {
      toErrors.push(messageOf(toOutcome.error));
      return;
    }
    const afterRows = checkedRows(loaded.list.rows, toOutcome.value);
    if (!fromOutcome.ok) {
      fromErrors.push(reasonOf(fromOutcome.error, versions.from.name));
      results.push({ kind: "after", setting, afterRows });
      return;
    }
    const beforeRows = checkedRows(loaded.list.rows, fromOutcome.value);
    results.push({
      kind: "compare",
      setting,
      beforeRows,
      afterRows,
      comparison: compareRuns(beforeRows, afterRows, setting),
    });
  });
  return { results, fromErrors, toErrors };
}
