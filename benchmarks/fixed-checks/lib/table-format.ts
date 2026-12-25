import type { Rate } from "./summary.ts";

const LEFT_WIDTH = 25;
const GAP = "   ";

export function percent(count: number, total: number): string {
  if (total === 0) return "-";
  return `${((count / total) * 100).toFixed(1)}%`;
}

export function stopped(rate: Rate): number {
  return rate.refused + rate.asked + rate.askedAfterYes;
}

export function formatCells(
  left: string,
  cells: readonly string[],
  widths: readonly number[],
): string {
  let line = left.padEnd(LEFT_WIDTH);
  cells.forEach((cell, index) => {
    const width = widths[index] ?? cell.length;
    line += GAP + cell.padStart(width);
  });
  return line;
}

export function formatText(left: string, text: string): string {
  return formatCells(left, [text], [text.length]);
}

export function countCell(count: number): string {
  return count === 0 ? "-" : String(count);
}
