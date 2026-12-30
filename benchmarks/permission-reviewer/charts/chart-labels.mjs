// Finds a free spot for each label on the price/performance chart.

const CHAR_WIDTH = 6.3;
// Label offsets tried after the near spots, each joined to its point by a line.
const FAR_OFFSETS = [
  ...[
    [60, -44, 52],
    [95, -66, 74],
    [110, -30, 40],
    [130, -88, 96],
  ].flatMap(([dx, up, down]) => [
    [dx, up, "start"],
    [dx, down, "start"],
    [-dx, up, "end"],
    [-dx, down, "end"],
  ]),
  ...[60, 90, 120].flatMap((dy) => [
    [30, dy, "start"],
    [-30, dy, "end"],
  ]),
];

const overlaps = (a, b) =>
  a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;

/** The first free spot for a label inside `plot`, or null; the spot is added to `taken`. */
export function placeLabel(p, text, taken, plot) {
  const w = text.length * CHAR_WIDTH;
  const spots = [
    { x: p.x + 9, y: p.y + 4, anchor: "start", x1: p.x + 8, x2: p.x + 9 + w },
    { x: p.x - 9, y: p.y + 4, anchor: "end", x1: p.x - 9 - w, x2: p.x - 8 },
    { x: p.x, y: p.y - 10, anchor: "middle", x1: p.x - w / 2, x2: p.x + w / 2 },
    { x: p.x, y: p.y + 18, anchor: "middle", x1: p.x - w / 2, x2: p.x + w / 2 },
    { x: p.x, y: p.y - 13, anchor: "middle", x1: p.x - w / 2, x2: p.x + w / 2 },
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
    ...FAR_OFFSETS.map(([dx, dy, anchor]) => ({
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
      box.x1 >= plot.left &&
      box.x2 <= plot.right &&
      box.y1 >= plot.top &&
      box.y2 <= plot.bottom;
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
