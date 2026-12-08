// Point and label positions for the price/performance chart; no drawing.

const PLOT = { left: 80, right: 860, top: 56, bottom: 440 };
const Y_MIN = 85;
const Y_MAX = 100;
const CHAR_WIDTH = 6.3;
const STATUSES = new Set(["recommended", "passes", "excluded"]);
const KINDS = new Set(["alone", "paired"]);

function check(s) {
  if (!STATUSES.has(s.status))
    throw new Error(`Unknown status for ${s.name}: ${s.status}`);
  if (!KINDS.has(s.kind))
    throw new Error(`Unknown kind for ${s.name}: ${s.kind}`);
}

const overlaps = (a, b) =>
  a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;

function placeLabel(p, text, taken) {
  const w = text.length * CHAR_WIDTH;
  const spots = [
    { x: p.x + 9, y: p.y + 4, anchor: "start", x1: p.x + 8, x2: p.x + 9 + w },
    { x: p.x - 9, y: p.y + 4, anchor: "end", x1: p.x - 9 - w, x2: p.x - 8 },
    { x: p.x, y: p.y - 10, anchor: "middle", x1: p.x - w / 2, x2: p.x + w / 2 },
    { x: p.x, y: p.y + 18, anchor: "middle", x1: p.x - w / 2, x2: p.x + w / 2 },
    {
      x: p.x + 30,
      y: p.y - 24,
      anchor: "start",
      x1: p.x + 29,
      x2: p.x + 30 + w,
      far: true,
    },
    {
      x: p.x + 30,
      y: p.y + 32,
      anchor: "start",
      x1: p.x + 29,
      x2: p.x + 30 + w,
      far: true,
    },
    {
      x: p.x - 30,
      y: p.y - 24,
      anchor: "end",
      x1: p.x - 30 - w,
      x2: p.x - 29,
      far: true,
    },
    {
      x: p.x - 30,
      y: p.y + 32,
      anchor: "end",
      x1: p.x - 30 - w,
      x2: p.x - 29,
      far: true,
    },
    ...[
      [60, -44, "start"],
      [60, 52, "start"],
      [-60, -44, "end"],
      [-60, 52, "end"],
      [95, -66, "start"],
      [95, 74, "start"],
      [-95, -66, "end"],
      [-95, 74, "end"],
      [110, -30, "start"],
      [110, 40, "start"],
      [-110, -30, "end"],
      [-110, 40, "end"],
      [130, -88, "start"],
      [130, 96, "start"],
      [-130, -88, "end"],
      [-130, 96, "end"],
    ].map(([dx, dy, anchor]) => ({
      x: p.x + dx,
      y: p.y + dy,
      anchor,
      x1: anchor === "start" ? p.x + dx - 1 : p.x + dx - w,
      x2: anchor === "start" ? p.x + dx + w : p.x + dx + 1,
      far: true,
    })),
  ];
  for (const s of spots) {
    const box = { x1: s.x1, x2: s.x2, y1: s.y - 10, y2: s.y + 2 };
    const inside =
      box.x1 >= PLOT.left &&
      box.x2 <= PLOT.right &&
      box.y1 >= PLOT.top &&
      box.y2 <= PLOT.bottom;
    if (inside && !taken.some((t) => overlaps(t, box))) {
      taken.push(box);
      if (s.far)
        taken.push({
          x1: Math.min(p.x, s.x) - 1,
          x2: Math.max(p.x, s.x) + 1,
          y1: Math.min(p.y, s.y - 4) - 1,
          y2: Math.max(p.y, s.y - 4) + 1,
        });
      return s;
    }
  }
  return null;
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
  }));
  const order = [
    ...points.filter((p) => p.status === "recommended"),
    ...points.filter((p) => p.status !== "recommended"),
  ];
  for (const p of order) {
    const spot = placeLabel(p, labelText(p), taken);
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
