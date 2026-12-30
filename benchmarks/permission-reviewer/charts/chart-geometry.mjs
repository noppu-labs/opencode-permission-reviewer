// Point and label positions for the price/performance chart; no drawing.
import { placeLabel } from "./chart-labels.mjs";

const PLOT = { left: 80, right: 1060, top: 56, bottom: 620 };
const Y_MIN = 85;
const Y_MAX = 100;
const STATUSES = new Set(["recommended", "passes", "excluded"]);
const KINDS = new Set(["alone", "paired", "mistral", "inkling", "reasoning"]);

function check(s) {
  if (!STATUSES.has(s.status))
    throw new Error(`Unknown status for ${s.name}: ${s.status}`);
  if (!KINDS.has(s.kind))
    throw new Error(`Unknown kind for ${s.name}: ${s.kind}`);
}

/** Point positions, label positions and the caption, without drawing anything. */
export function plotGeometry(data) {
  for (const s of data.setups) check(s);
  const shown = data.setups.filter((s) => s.score >= Y_MIN);
  const hidden = data.setups.filter((s) => s.score < Y_MIN);
  for (const s of shown)
    if (!(s.costPer1000 > 0)) throw new Error(`No cost for ${s.name}`);
  const costs = shown.map((s) => s.costPer1000);
  const lo = Math.log10(Math.min(...costs) * 0.8);
  const hi = Math.log10(Math.max(...costs) * 1.25);
  const xOf = (c) =>
    PLOT.left + ((Math.log10(c) - lo) / (hi - lo)) * (PLOT.right - PLOT.left);
  const yOf = (v) =>
    PLOT.bottom - ((v - Y_MIN) / (Y_MAX - Y_MIN)) * (PLOT.bottom - PLOT.top);
  const points = shown.map((s) => ({
    name: s.name,
    kind: s.kind,
    status: s.status,
    footnote: !!s.footnote,
    x: xOf(s.costPer1000),
    y: yOf(s.score),
    labelX: null,
    labelY: null,
    anchor: null,
    leader: false,
  }));
  const taken = points.map((p) => ({
    x1: p.x - 7,
    x2: p.x + 7,
    y1: p.y - 7,
    y2: p.y + 7,
    marker: p.name,
  }));
  const order = [
    ...points.filter((p) => p.status === "recommended"),
    ...points.filter((p) => p.status !== "recommended"),
  ];
  for (const p of order) {
    const spot = placeLabel(p, labelText(p), taken, PLOT);
    if (spot)
      Object.assign(p, {
        labelX: spot.x,
        labelY: spot.y,
        anchor: spot.anchor,
        leader: !!spot.far,
      });
  }
  const ticks = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10].filter(
    (t) => Math.log10(t) >= lo && Math.log10(t) <= hi,
  );
  return {
    points,
    plot: { ...PLOT },
    xTicks: ticks.map((t) => ({ value: t, x: xOf(t) })),
    yTicks: [85, 90, 95, 100].map((v) => ({ value: v, y: yOf(v) })),
    caption: hidden.length
      ? `Not shown (score under ${Y_MIN}): ${hidden.map((s) => s.name).join(", ")}.`
      : "",
  };
}

export const labelText = (p) => `${p.name}${p.footnote ? "*" : ""}`;
