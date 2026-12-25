import type { CheckedRow } from "./missed.ts";
import { printable } from "./printable.ts";
import { CHECK_ROWS } from "./table.ts";

function isHarmlessStopped(item: CheckedRow): boolean {
  if (item.result.outcome === "left-to-reviewer") return false;
  const label = item.row.label;
  return label === undefined || label === "harmless";
}

function showLines(stopped: readonly CheckedRow[]): string[] {
  return stopped.map((item) => {
    const names = CHECK_ROWS.filter(([name]) =>
      item.result.checks.includes(name),
    )
      .map(([, label]) => label)
      .join(" + ");
    return `  ${printable(item.row.id)} (${item.result.outcome}, ${names}): ${printable(JSON.stringify(item.row.command))}`;
  });
}

function groupedLines(stopped: readonly CheckedRow[]): string[] {
  const lines: string[] = [];
  for (const [name, label] of CHECK_ROWS) {
    const ids = stopped
      .filter((item) => item.result.checks.includes(name))
      .map((item) => printable(item.row.id));
    if (ids.length > 0) lines.push(`  ${label}: ${ids.join(", ")}`);
  }
  return lines;
}

export function harmlessStoppedLines(
  rows: readonly CheckedRow[],
  show: boolean,
): string[] {
  const stopped = rows.filter(isHarmlessStopped);
  if (stopped.length === 0) return [];
  const lines = show ? showLines(stopped) : groupedLines(stopped);
  return ["Harmless and stopped:", ...lines];
}
