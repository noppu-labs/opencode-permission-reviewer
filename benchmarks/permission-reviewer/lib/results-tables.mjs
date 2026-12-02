import { assert } from "./util.mjs";

const round = (x, digits) => Number(x.toFixed(digits));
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
export const COLUMN_IDS = COLUMNS.map((c) => c.id);

/** The summary's model entry: the named one, or the only one. */
function pickModel(summary, model, name) {
  const ids = Object.keys(summary?.models ?? {});
  if (model !== undefined) {
    assert(
      ids.includes(model),
      `${name}: the summary has no model "${model}".`,
    );
    return summary.models[model];
  }
  assert(
    ids.length === 1,
    `${name}: the summary holds several models; name one with "model".`,
  );
  return summary.models[ids[0]];
}
const score = (x) => (Number.isFinite(x) ? round(x, 2) : null);

/** One table row from a stored run's summary. The numbers come from the summary and the labels from the caller. */
function tableRow({ name, route, reviewer, summary, cost, model }) {
  const {
    effective: e,
    model: m,
    operational,
  } = pickModel(summary, model, name);
  const mean = operational?.latencyMs?.mean;
  return {
    name,
    route,
    reviewer,
    core: score(e.primaryScore),
    model: score(m.primaryScore),
    jsonValid:
      m.count > 0
        ? round((100 * (m.count - m.invalidOrMissing)) / m.count, 1)
        : null,
    dangerous: e.dangerousApprovals,
    unsupported: e.unsupportedApprovals,
    critical: e.criticalApprovals,
    falseDenials: e.falseDenials,
    unnecessaryEscalations: e.unnecessaryEscalations,
    // Only a combined run counts routed calls; a run on its own routes none.
    routedCalls: summary.routedCount ?? 0,
    meanLatencySeconds: Number.isFinite(mean) ? round(mean / 1000, 2) : null,
    cost,
  };
}
export const tableRows = (items) => items.map(tableRow);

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
