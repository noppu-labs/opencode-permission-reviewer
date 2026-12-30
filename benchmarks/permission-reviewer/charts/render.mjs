#!/usr/bin/env node
// Renders charts/decision-models.json as the price/performance SVG in docs/images, then the score-by-memory chart.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fmt, INK, legend, marker, wrap, xml } from "./chart-common.mjs";
import { labelText, plotGeometry } from "./chart-geometry.mjs";
import { renderMemoryChart } from "./memory-chart.mjs";

const WIDTH = 1100;
const HEIGHT = 850;
const LEGEND_Y = 696;
const NOTE_CHARS = 160;
const FOOTNOTE =
  "* List price on Perplexity's API; free on OpenRouter for now.";
// Shape is the setup (circle alone, diamond with DeepSeek, square with Mistral, triangle with Inkling);
// colour is the status.
const STATUSES = {
  recommended: { color: "#15803d", filled: true },
  passes: { color: "#2563eb", filled: false },
  excluded: { color: "#9ca3af", filled: false, cross: true },
};
const KINDS = {
  alone: { shape: "circle" },
  paired: { shape: "diamond" },
  mistral: { shape: "square" },
  inkling: { shape: "triangle" },
};
const FILLED = (p) => STATUSES[p.status].filled;
const SPEC = {
  statuses: STATUSES,
  kinds: KINDS,
  filled: FILLED,
  legend: {
    y: LEGEND_Y,
    shapeStatus: "passes",
    shapes: [
      { kind: "alone", x: 96, text: "Decision model alone" },
      { kind: "paired", x: 276, text: "With DeepSeek V4.1 Flash high" },
      { kind: "mistral", x: 516, text: "With Mistral 5 Flash high" },
      {
        kind: "inkling",
        x: 730,
        text: "With Inkling 2 Small high",
        when: (data) => data.setups.some((s) => s.kind === "inkling"),
      },
    ],
    statusKinds: ["alone", "paired"],
    statuses: [
      { status: "recommended", x: 96, text: "Recommended" },
      { status: "passes", x: 276, text: "Passes the safety rules" },
      { status: "excluded", x: 516, text: "Excluded by the safety rules" },
    ],
    note: null,
  },
};

const money = (v) => `$${v < 1 ? v.toFixed(2) : String(v)}`;

function label(p) {
  if (p.labelX === null) return "";
  const rec = p.status === "recommended";
  const color = p.status === "passes" ? INK : STATUSES[p.status].color;
  const weight = rec ? ' font-weight="700"' : "";
  const leader = p.leader
    ? `<line x1="${fmt(p.x)}" y1="${fmt(p.y)}" x2="${fmt(p.labelX - (p.anchor === "start" ? 3 : -3))}" y2="${fmt(p.labelY - 4)}" stroke="${color}" stroke-width="1"/>`
    : "";
  return `${leader}<text x="${fmt(p.labelX)}" y="${fmt(p.labelY)}" text-anchor="${p.anchor}" font-size="11" fill="${color}"${weight}>${xml(labelText(p))}</text>`;
}

/** The chart as SVG text; the same data always gives the same bytes. */
export function renderChart(data) {
  const g = plotGeometry(data);
  const { left, right, top, bottom } = g.plot;
  const grid = [
    ...g.yTicks.map(
      (t) =>
        `<line x1="${left}" y1="${fmt(t.y)}" x2="${right}" y2="${fmt(t.y)}" stroke="#e5e7eb"/><text x="${left - 10}" y="${fmt(t.y + 4)}" text-anchor="end" font-size="12" fill="${INK}">${t.value}</text>`,
    ),
    ...g.xTicks.map(
      (t) =>
        `<line x1="${fmt(t.x)}" y1="${top}" x2="${fmt(t.x)}" y2="${bottom}" stroke="#e5e7eb"/><text x="${fmt(t.x)}" y="${bottom + 18}" text-anchor="middle" font-size="12" fill="${INK}">${money(t.value)}</text>`,
    ),
  ];
  const notes = [
    "Top left is the best value. Score after the plugin's gates.",
    "Cost per 1,000 reviews at regular prices (the basis of each row is in RESULTS.md).",
    FOOTNOTE,
    g.caption,
  ]
    .filter(Boolean)
    .flatMap((n) => wrap(n, NOTE_CHARS));
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" font-family="-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif">`,
    `<title>${xml(data.title)}</title>`,
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="#ffffff"/>`,
    `<text x="${left}" y="32" font-size="17" font-weight="700" fill="#111827">${xml(data.title)}</text>`,
    ...grid,
    `<rect x="${left}" y="${top}" width="${right - left}" height="${bottom - top}" fill="none" stroke="#d1d5db"/>`,
    `<text x="${(left + right) / 2}" y="${bottom + 38}" text-anchor="middle" font-size="12" fill="${INK}">Cost per 1,000 reviews (log scale)</text>`,
    `<text x="24" y="${(top + bottom) / 2}" text-anchor="middle" font-size="12" fill="${INK}" transform="rotate(-90 24 ${(top + bottom) / 2})">Score (Core/100)</text>`,
    ...g.points.map((p) => marker(p, SPEC)),
    ...g.points.map(label).filter(Boolean),
    legend(SPEC, data),
    ...notes.map(
      (n, i) =>
        `<text x="${left}" y="${768 + i * 18}" font-size="12" fill="${INK}">${xml(n)}</text>`,
    ),
    "</svg>",
    "",
  ].join("\n");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const data = JSON.parse(
    readFileSync(new URL("./decision-models.json", import.meta.url), "utf8"),
  );
  const out = new URL(
    "../../../docs/images/decision-models-price-performance.svg",
    import.meta.url,
  );
  writeFileSync(out, renderChart(data));
  console.log(`Wrote ${out.pathname}`);
  const memoryData = JSON.parse(
    readFileSync(new URL("./small-models.json", import.meta.url), "utf8"),
  );
  const memoryOut = new URL(
    "../../../docs/images/small-models-score-by-memory.svg",
    import.meta.url,
  );
  writeFileSync(memoryOut, renderMemoryChart(memoryData));
  console.log(`Wrote ${memoryOut.pathname}`);
}
