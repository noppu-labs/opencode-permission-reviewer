// Finds a free spot for each label on the price/performance chart.

const CHAR_WIDTH = 6.3;
// Label offsets tried after the near spots, each joined to its point by a line.
const FAR_OFFSETS = [
  [60, -44, "start"],
  [60, 52, "start"],
  [-60, -44, "end"],
  [-60, 52, "end"],
  [95, 74, "start"],
  [80, 20, "start"],
  [95, -66, "start"],
  [-95, -66, "end"],
  [-95, 74, "end"],
  ...[
    [110, -30, 40],
    [130, -88, 96],
  ].flatMap(([dx, up, down]) => [
    [dx, up, "start"],
    [dx, down, "start"],
    [-dx, up, "end"],
    [-dx, down, "end"],
  ]),
  ...[90, 60, 120].flatMap((dy) => [
    [30, dy, "start"],
    [-30, dy, "end"],
  ]),
  [4, -46, "start"],
];

const overlaps = (a, b) =>
  a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;

function axisRange(start, delta, min, max) {
  if (delta === 0)
    return start >= min && start <= max ? [-Infinity, Infinity] : null;
  const a = (min - start) / delta;
  const b = (max - start) / delta;
  return [Math.min(a, b), Math.max(a, b)];
}

function crossesBox(line, box) {
  const xr = axisRange(line.x1, line.x2 - line.x1, box.x1, box.x2);
  const yr = axisRange(line.y1, line.y2 - line.y1, box.y1, box.y2);
  if (xr === null || yr === null) return false;
  return Math.max(0, xr[0], yr[0]) <= Math.min(1, xr[1], yr[1]);
}

/** The first free spot for a label inside `plot`, or null; the spot is added to `taken`. */
export function placeLabel(p, text, taken, plot) {
  const w = text.length * CHAR_WIDTH;
  const spots = [
    { x: p.x + 9, y: p.y + 4, anchor: "start", x1: p.x + 8, x2: p.x + 9 + w },
    { x: p.x - 9, y: p.y + 4, anchor: "end", x1: p.x - 9 - w, x2: p.x - 8 },
    { x: p.x, y: p.y - 10, anchor: "middle", x1: p.x - w / 2, x2: p.x + w / 2 },
    { x: p.x, y: p.y + 18, anchor: "middle", x1: p.x - w / 2, x2: p.x + w / 2 },
    {
      x: p.x - 25,
      y: p.y - 13,
      anchor: "start",
      x1: p.x - 26,
      x2: p.x - 25 + w,
    },
    {
      x: p.x + 18,
      y: p.y - 14,
      anchor: "end",
      x1: p.x + 18 - w,
      x2: p.x + 19,
    },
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
  const boxes = taken.filter((t) => !t.leader);
  const obstacles = taken.filter(
    (t) => t.label || (t.marker && t.marker !== p.name),
  );
  const leaders = taken.filter((t) => t.leader);
  const lineOf = (s) => ({
    x1: p.x,
    y1: p.y,
    x2: s.x - (s.anchor === "start" ? 3 : -3),
    y2: s.y - 4,
  });
  const free = (s) => {
    const box = { x1: s.x1, x2: s.x2, y1: s.y - 10, y2: s.y + 2 };
    const inside =
      box.x1 >= plot.left &&
      box.x2 <= plot.right &&
      box.y1 >= plot.top &&
      box.y2 <= plot.bottom;
    if (!inside || boxes.some((t) => overlaps(t, box))) return null;
    if (leaders.some((l) => crossesBox(l, box))) return null;
    return box;
  };
  const crosses = ({ s, box }) => {
    const line = lineOf(s);
    return [box, ...obstacles].some((b) => crossesBox(line, b));
  };
  const candidates = spots
    .map((s) => {
      const box = free(s);
      return box === null ? null : { s, box };
    })
    .filter(Boolean);
  const chosen =
    candidates.find((c) => !c.s.far) ??
    candidates.find((c) => c.s.far && !crosses(c)) ??
    candidates.find((c) => c.s.far);
  if (!chosen) return null;
  const { s, box } = chosen;
  taken.push({ ...box, label: true });
  if (s.far) taken.push({ ...lineOf(s), leader: true });
  return s;
}
