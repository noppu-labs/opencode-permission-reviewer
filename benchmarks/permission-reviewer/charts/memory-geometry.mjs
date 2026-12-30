// Column, slot and point positions for the small models score-by-memory chart; no drawing.
const WIDTH = 1200;
const HEIGHT = 1010;
const PLOT = { left: 80, right: 1180, top: 64, bottom: 620 };
export const LEGEND_Y = 850;
export const NOTES_TOP = 928;
const Y_TICKS = [50, 70, 80, 90, 95, 98, 99];

export const statuses = {
  good: { color: "#15803d" },
  warning: { color: "#b45309" },
  "not-recommended": { color: "#9ca3af", text: "#6b7280", cross: true },
};

export const kinds = {
  reasoning: { shape: "circle", filled: true },
  decision: { shape: "triangle", filled: true },
  "local-pair": { shape: "square", filled: true },
  "cloud-pair": { shape: "diamond", filled: false },
  cloud: { shape: "triangle", filled: false },
};

export const filled = (p) => kinds[p.kind].filled;

/** Position on a log scale of the distance to 100; 50 is the bottom, 99.5 the top. */
function yPosition(v, plot) {
  if (v < 50) return plot.bottom;
  const d = Math.log10(100 - v);
  const bottom = Math.log10(50);
  const top = Math.log10(0.5);
  return (
    plot.bottom + ((d - bottom) / (top - bottom)) * (plot.top - plot.bottom)
  );
}

function check(s) {
  if (!Object.hasOwn(statuses, s.status))
    throw new Error(`Unknown status for ${s.name}: ${s.status}`);
  if (!Object.hasOwn(kinds, s.kind))
    throw new Error(`Unknown kind for ${s.name}: ${s.kind}`);
  if (
    !(
      typeof s.score === "number" &&
      Number.isFinite(s.score) &&
      s.score >= 0 &&
      s.score <= 100
    )
  )
    throw new Error(`Invalid score for ${s.name}: ${s.score}`);
  if (
    s.kind !== "cloud" &&
    !(typeof s.memory === "number" && Number.isFinite(s.memory) && s.memory > 0)
  )
    throw new Error(
      `Missing or non-positive memory for ${s.name}: ${s.memory}`,
    );
}

function groupByMemory(shown) {
  const memories = [...new Set(shown.map((s) => s.memory))];
  memories.sort((a, b) => a - b);
  const byMemory = new Map(memories.map((memory) => [memory, new Map()]));
  for (const s of shown) {
    const slots = byMemory.get(s.memory);
    const name = s.slot ?? s.name;
    if (!slots.has(name)) slots.set(name, []);
    slots.get(name).push(s);
  }
  return memories.map((memory) => ({
    memory,
    slots: [...byMemory.get(memory).entries()]
      .map(([name, points]) => ({
        name,
        memory,
        best: Math.max(...points.map((p) => p.score)),
        points,
      }))
      .sort((a, b) => b.best - a.best || a.name.localeCompare(b.name)),
  }));
}

function buildSlot(group, x, plot) {
  const base =
    group.points.find((p) => p.kind !== "cloud-pair") ?? group.points[0];
  const points = group.points.map((s) => ({
    name: s.name,
    slot: group.name,
    kind: s.kind,
    status: s.status,
    score: s.score,
    memory: group.memory,
    x,
    y: yPosition(s.score, plot),
    low: s.score < 50,
  }));
  return {
    name: group.name,
    memory: group.memory,
    x,
    color: statuses[base.status].text ?? statuses[base.status].color,
    bold: base.status === "good",
    labelY: plot.bottom + 34,
    points,
  };
}

function layout(grouped) {
  const totalSlots = grouped.reduce((n, c) => n + c.slots.length, 0);
  const slotWidth = (PLOT.right - PLOT.left) / Math.max(totalSlots, 1);
  const slots = [];
  const columns = [];
  const points = [];
  let index = 0;
  for (const [ci, column] of grouped.entries()) {
    const start = index;
    for (const group of column.slots) {
      const x = PLOT.left + (index + 0.5) * slotWidth;
      const slot = buildSlot(group, x, PLOT);
      slots.push(slot);
      points.push(...slot.points);
      index++;
    }
    columns.push({
      memory: column.memory,
      title: column.memory === 0 ? "cloud" : `${column.memory} GB`,
      x: PLOT.left + start * slotWidth,
      width: (index - start) * slotWidth,
      shaded: ci % 2 === 1,
    });
  }
  return { slots, columns, points, slotWidth };
}

export function plotMemoryGeometry(data) {
  const setups = data.setups.map((s) => {
    check(s);
    return { ...s, memory: s.kind === "cloud" ? 0 : s.memory };
  });
  const shown = setups.filter((s) => s.score < 99.5);
  const hidden = setups.filter((s) => s.score >= 99.5);
  const { slots, columns, points, slotWidth } = layout(groupByMemory(shown));
  const links = slots
    .filter((slot) => slot.points.length > 1)
    .map((slot) => ({
      x: slot.x,
      y1: Math.min(...slot.points.map((p) => p.y)),
      y2: Math.max(...slot.points.map((p) => p.y)),
    }));
  const cloud = points.find((p) => p.kind === "cloud");
  const caption = hidden.length
    ? `Not shown (score 99.5 or more): ${hidden.map((s) => s.name).join(", ")}.`
    : "";
  return {
    width: WIDTH,
    height: HEIGHT,
    points,
    slots,
    columns,
    links,
    reference: cloud ? { y: cloud.y } : null,
    plot: { ...PLOT },
    slotWidth,
    yTicks: Y_TICKS.map((v) => ({ value: v, y: yPosition(v, PLOT) })),
    caption,
  };
}
