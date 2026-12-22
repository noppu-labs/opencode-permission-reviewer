#!/usr/bin/env node
// Renders charts/decision-models.json as the price/performance SVG in docs/images.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { labelText, plotGeometry } from "./chart-geometry.mjs";

const WIDTH = 1100;
const HEIGHT = 850;
const LEGEND_Y = 696;
const NOTE_CHARS = 160;
const FOOTNOTE =
  "* List price on Perplexity's API; free on OpenRouter for now.";
// Shape is the setup (circle alone, diamond with DeepSeek, square with Mistral); colour is the status.
const COLORS = {
  recommended: "#15803d",
  passes: "#2563eb",
  excluded: "#9ca3af",
};
const INK = "#374151";

const fmt = (n) => Number(n.toFixed(1)).toString();
const xml = (s) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const money = (v) => `$${v < 1 ? v.toFixed(2) : String(v)}`;

/** Break a note at spaces so that it fits the chart's width. */
function wrap(text) {
  const lines = [""];
  for (const word of text.split(" ")) {
    const line = lines.at(-1);
    if (line && line.length + word.length + 1 > NOTE_CHARS) lines.push(word);
    else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return lines;
}

/** The open SVG tag of a setup's shape. */
function outline(p, x, y) {
  if (p.kind === "alone") return `<circle cx="${x}" cy="${y}" r="6"`;
  if (p.kind === "mistral")
    return `<rect x="${fmt(p.x - 5.5)}" y="${fmt(p.y - 5.5)}" width="11" height="11"`;
  return `<path d="M${x} ${fmt(p.y - 7.5)} L${fmt(p.x + 7.5)} ${y} L${x} ${fmt(p.y + 7.5)} L${fmt(p.x - 7.5)} ${y} Z"`;
}

function marker(p) {
  const color = p.color ?? COLORS[p.status];
  const fill = p.status === "recommended" ? color : "#ffffff";
  const x = fmt(p.x);
  const y = fmt(p.y);
  const shape = `${outline(p, x, y)} fill="${fill}" stroke="${color}" stroke-width="1.8"/>`;
  const cross =
    p.status === "excluded"
      ? `<path d="M${fmt(p.x - 3)} ${fmt(p.y - 3)} L${fmt(p.x + 3)} ${fmt(p.y + 3)} M${fmt(p.x + 3)} ${fmt(p.y - 3)} L${fmt(p.x - 3)} ${fmt(p.y + 3)}" stroke="${color}" stroke-width="1.6"/>`
      : "";
  return shape + cross;
}

function label(p) {
  if (p.labelX === null) return "";
  const rec = p.status === "recommended";
  const color = p.status === "passes" ? INK : COLORS[p.status];
  const weight = rec ? ' font-weight="700"' : "";
  const leader = p.leader
    ? `<line x1="${fmt(p.x)}" y1="${fmt(p.y)}" x2="${fmt(p.labelX - (p.anchor === "start" ? 3 : -3))}" y2="${fmt(p.labelY - 4)}" stroke="${color}" stroke-width="1"/>`
    : "";
  return `${leader}<text x="${fmt(p.labelX)}" y="${fmt(p.labelY)}" text-anchor="${p.anchor}" font-size="11" fill="${color}"${weight}>${xml(labelText(p))}</text>`;
}

function legend() {
  const setups = [
    ["alone", 96, "Decision model alone"],
    ["paired", 276, "With DeepSeek V4.1 Flash high"],
    ["mistral", 516, "With Mistral 5 Flash high"],
  ].map(([kind, x, text]) => ({
    marks: [{ kind, status: "passes", color: INK, x, y: LEGEND_Y }],
    text,
  }));
  const statuses = [
    ["recommended", 96, "Recommended"],
    ["passes", 276, "Passes the safety rules"],
    ["excluded", 516, "Excluded by the safety rules"],
  ].map(([status, x, text]) => ({
    marks: ["alone", "paired"].map((kind, i) => ({
      kind,
      status,
      x: x + i * 20,
      y: LEGEND_Y + 24,
    })),
    text,
  }));
  return [...setups, ...statuses]
    .map(({ marks, text }) => {
      const last = marks.at(-1);
      return `${marks.map(marker).join("")}<text x="${last.x + 14}" y="${last.y + 4}" font-size="12" fill="${INK}">${xml(text)}</text>`;
    })
    .join("\n");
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
    "Cost per 1,000 reviews at regular prices, without temporary discounts (the basis of each row is in RESULTS.md).",
    FOOTNOTE,
    g.caption,
  ]
    .filter(Boolean)
    .flatMap(wrap);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" font-family="-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif">`,
    `<title>${xml(data.title)}</title>`,
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="#ffffff"/>`,
    `<text x="${left}" y="32" font-size="17" font-weight="700" fill="#111827">${xml(data.title)}</text>`,
    ...grid,
    `<rect x="${left}" y="${top}" width="${right - left}" height="${bottom - top}" fill="none" stroke="#d1d5db"/>`,
    `<text x="${(left + right) / 2}" y="${bottom + 38}" text-anchor="middle" font-size="12" fill="${INK}">Cost per 1,000 reviews (log scale)</text>`,
    `<text x="24" y="${(top + bottom) / 2}" text-anchor="middle" font-size="12" fill="${INK}" transform="rotate(-90 24 ${(top + bottom) / 2})">Score (Core/100)</text>`,
    ...g.points.map(marker),
    ...g.points.map(label).filter(Boolean),
    legend(),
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
}
