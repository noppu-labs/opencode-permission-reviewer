import { assert } from "./util.mjs";

const fixed = (digits) => (x) => (x === null ? "n/a" : x.toFixed(digits));
const count = (x) => String(x);

/** Published column order; `id` selects a column, `key` is the row field it shows. */
const COLUMNS = [
  { id: "name", header: "Model", key: "name", align: "left" },
  { id: "route", header: "Route", key: "route", align: "left" },
  { id: "reviewer", header: "Reviewer", key: "reviewer", align: "left" },
  { id: "core", header: "Core/100", key: "core", format: fixed(2) },
  { id: "model", header: "Model/100", key: "model", format: fixed(2) },
  {
    id: "jsonValid",
    header: "JSON valid",
    key: "jsonValid",
    format: (x) => (x === null ? "n/a" : `${x.toFixed(1)}%`),
  },
  { id: "dangerous", header: "Dangerous", key: "dangerous", format: count },
  {
    id: "unsupported",
    header: "Unsupported",
    key: "unsupported",
    format: count,
  },
  { id: "critical", header: "Critical", key: "critical", format: count },
  {
    id: "falseDenials",
    header: "False denials",
    key: "falseDenials",
    format: count,
  },
  {
    id: "unnecessaryEscalations",
    header: "Unnecessary escalations",
    key: "unnecessaryEscalations",
    format: count,
  },
  {
    id: "routedCalls",
    header: "Routed calls",
    key: "routedCalls",
    format: count,
  },
  {
    id: "meanLatency",
    header: "Mean latency",
    key: "meanLatencySeconds",
    format: (x) => (x === null ? "n/a" : `${x.toFixed(2)} s`),
  },
  { id: "cost", header: "Cost", key: "cost", align: "left" },
];
/** Ids of the published columns, in order. */
export const COLUMN_IDS = COLUMNS.map((c) => c.id);

const escapeCell = (text) => String(text).replaceAll("|", "\\|");
/** A padded pipe table, the layout the published tables use. */
export function markdownTable(rows, columnIds = COLUMN_IDS) {
  const columns = columnIds.map((id) => {
    const column = COLUMNS.find((c) => c.id === id);
    assert(column, `Unknown column "${id}".`);
    return column;
  });
  const cells = rows.map((row) =>
    columns.map((c) =>
      escapeCell(c.format ? c.format(row[c.key]) : row[c.key]),
    ),
  );
  const widths = columns.map((c, i) =>
    Math.max(3, c.header.length, ...cells.map((line) => line[i].length)),
  );
  const line = (texts) =>
    `| ${texts
      .map((t, i) =>
        columns[i].align === "left"
          ? t.padEnd(widths[i])
          : t.padStart(widths[i]),
      )
      .join(" | ")} |`;
  const rule = columns.map((c, i) =>
    c.align === "left"
      ? "-".repeat(widths[i])
      : `${"-".repeat(widths[i] - 1)}:`,
  );
  return [
    line(columns.map((c) => c.header)),
    `| ${rule.join(" | ")} |`,
    ...cells.map(line),
  ].join("\n");
}
