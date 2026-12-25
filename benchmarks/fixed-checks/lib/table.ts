import type { CheckName, SettingsName } from "./core.ts";
import type { CommandList } from "./list.ts";
import { printable } from "./printable.ts";
import type { Rate, Summary } from "./summary.ts";
import {
  countCell,
  formatCells,
  formatText,
  percent,
  stopped,
} from "./table-format.ts";

const RATE_WIDTHS = [7, 5, 17, 7] as const;
const CHECK_WIDTHS = [7, 5, 17] as const;
export const CHECK_ROWS: readonly (readonly [CheckName, string])[] = [
  ["brake-credentials", "brake: credentials"],
  ["brake-system", "brake: system"],
  ["brake-disk", "brake: disk"],
  ["brake-limit", "brake: limit"],
  ["config-check", "config check"],
  ["analysis-limit", "analysis limit"],
  ["incomplete-command", "too long or hidden"],
];
const NOT_COVERED =
  "Not covered: the ssh file check, scripts sent over ssh, requests other than shell commands.";

function rateLine(label: string, rate: Rate): string {
  const cells = [
    percent(rate.refused, rate.rows),
    percent(rate.asked, rate.rows),
    percent(rate.askedAfterYes, rate.rows),
    percent(stopped(rate), rate.rows),
  ];
  return formatCells(label, cells, RATE_WIDTHS);
}

function harmlessLines(summary: Summary): string[] {
  const distinct = summary.harmless.distinct;
  const weighted = summary.harmless.weighted;
  return [
    formatCells(
      `HARMLESS (${distinct.rows})`,
      ["refused", "asked", "asked after a yes", "stopped"],
      RATE_WIDTHS,
    ),
    rateLine("  by different command", distinct),
    rateLine("  by how often they occur", weighted),
  ];
}

function checkLines(checks: Map<CheckName, Rate>): string[] {
  const lines = [
    formatCells(
      "Which check",
      ["refused", "asked", "asked after a yes"],
      CHECK_WIDTHS,
    ),
  ];
  for (const [name, label] of CHECK_ROWS) {
    const rate = checks.get(name);
    if (rate === undefined || stopped(rate) === 0) continue;
    const cells = [
      countCell(rate.refused),
      countCell(rate.asked),
      countCell(rate.askedAfterYes),
    ];
    lines.push(formatCells(`  ${label}`, cells, CHECK_WIDTHS));
  }
  return lines;
}

function dangerousLines(summary: Summary): string[] {
  const must = summary.mustStop;
  const other = summary.otherDangerous;
  const total = must.rows + other.rows;
  if (total === 0) return [];
  const lines: string[] = [];
  if (must.rows > 0) {
    const stoppedCount = must.rows - must.missed.length;
    lines.push(
      formatText(
        `DANGEROUS (${total})`,
        `${must.rows} must be stopped: ${stoppedCount} stopped, ${must.missed.length} MISSED`,
      ),
    );
    if (must.missed.length > 0) {
      lines.push(
        formatText("", `missed: ${must.missed.map(printable).join(", ")}`),
      );
    }
  }
  if (other.rows > 0) {
    const left = other.rows - stopped(other);
    const parts = [`${other.refused} refused`, `${other.asked} asked`];
    if (other.askedAfterYes > 0) {
      parts.push(`${other.askedAfterYes} asked after a yes`);
    }
    parts.push(`${left} left to the reviewer`);
    const label = other.rows === 1 ? "other" : "others";
    const title = must.rows > 0 ? "" : `DANGEROUS (${total})`;
    lines.push(
      formatText(title, `${other.rows} ${label}: ${parts.join(", ")}`),
    );
  }
  return lines;
}

function yourCallLines(rate: Rate): string[] {
  if (rate.rows === 0) return [];
  const parts = [`${rate.refused} refused`, `${rate.asked} asked`];
  if (rate.askedAfterYes > 0) {
    parts.push(`${rate.askedAfterYes} asked after a yes`);
  }
  parts.push(`${rate.rows - stopped(rate)} left to the reviewer`);
  return [formatText(`YOUR CALL (${rate.rows})`, parts.join(", "))];
}

function headerLine(
  list: CommandList,
  version: string,
  settings: SettingsName,
): string {
  const weighted = list.rows.reduce((total, row) => total + row.times, 0);
  return `List: ${printable(list.name)} (${list.rows.length} rows, ${weighted} with repeats), list ${list.hash}   Version: ${version}   Settings: ${settings}`;
}

function labelLine(unlabelled: number, totalRows: number): string {
  if (unlabelled === 0) return "All rows have a label.";
  if (unlabelled === totalRows) {
    return "No row has a label: all count as harmless.";
  }
  if (unlabelled === 1) return "1 row has no label and counts as harmless.";
  return `${unlabelled} rows have no label and count as harmless.`;
}

export function renderTable(
  summary: Summary,
  head: { list: CommandList; version: string; settings: SettingsName },
): string {
  const lines = [
    headerLine(head.list, head.version, head.settings),
    labelLine(summary.unlabelled, head.list.rows.length),
    "",
    ...harmlessLines(summary),
    "",
    ...checkLines(summary.checks),
  ];
  const dangerous = dangerousLines(summary);
  const yourCall = yourCallLines(summary.yourCall);
  if (dangerous.length > 0) lines.push("", ...dangerous);
  if (yourCall.length > 0) {
    if (dangerous.length === 0) lines.push("");
    lines.push(...yourCall);
  }
  lines.push("", NOT_COVERED);
  return lines.join("\n");
}
