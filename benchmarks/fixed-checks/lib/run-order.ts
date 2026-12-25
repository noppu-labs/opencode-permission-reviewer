import type { CheckedCommand } from "./core.ts";
import type { ListRow } from "./list.ts";
import type { CheckedRow } from "./missed.ts";
import type { CommandInput } from "./versions.ts";

export async function runSequential<T>(
  items: readonly T[],
  task: (item: T) => Promise<void>,
): Promise<void> {
  const step = async (index: number): Promise<void> => {
    const item = items[index];
    if (item === undefined) return;
    await task(item);
    await step(index + 1);
  };
  await step(0);
}

export function commandInputs(rows: readonly ListRow[]): CommandInput[] {
  return rows.map(
    (row): CommandInput => ({
      id: row.id,
      command: row.command,
      ...(row.workdir === undefined ? {} : { workdir: row.workdir }),
    }),
  );
}

export function checkedRows(
  rows: readonly ListRow[],
  commands: readonly CheckedCommand[],
): CheckedRow[] {
  const checked: CheckedRow[] = [];
  for (const [index, row] of rows.entries()) {
    const result = commands[index];
    if (result === undefined) throw new Error("missing result");
    checked.push({ row, result });
  }
  return checked;
}
