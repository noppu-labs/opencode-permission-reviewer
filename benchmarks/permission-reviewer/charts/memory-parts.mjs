// SVG pieces of the small models score-by-memory chart besides the title, markers and legend.
import { fmt, INK, xml } from "./chart-common.mjs";
import { statuses } from "./memory-geometry.mjs";

export function columnsSvg(g, top, bottom) {
  const grounds = g.columns
    .filter((c) => c.shaded)
    .map(
      (c) =>
        `<rect x="${fmt(c.x)}" y="${top}" width="${fmt(c.width)}" height="${bottom - top}" fill="#f9fafb"/>`,
    );
  const lines = g.columns
    .slice(1)
    .map(
      (c) =>
        `<line x1="${fmt(c.x)}" y1="${top}" x2="${fmt(c.x)}" y2="${bottom}" stroke="#e5e7eb"/>`,
    );
  return [...grounds, ...lines];
}

export function gridSvg(g, left, right) {
  return g.yTicks.map(
    (t) =>
      `<line x1="${left}" y1="${fmt(t.y)}" x2="${right}" y2="${fmt(t.y)}" stroke="#e5e7eb"/><text x="${left - 10}" y="${fmt(t.y + 4)}" text-anchor="end" font-size="12" fill="${INK}">${t.value}</text>`,
  );
}

export function headersSvg(g, top) {
  return g.columns.map(
    (c) =>
      `<text x="${fmt(c.x + c.width / 2)}" y="${top + 18}" text-anchor="middle" font-size="11" font-weight="700" fill="${INK}">${xml(c.title)}</text>`,
  );
}

export function referenceLine(g, left, right) {
  if (!g.reference) return "";
  return `<line x1="${left}" y1="${fmt(g.reference.y)}" x2="${right}" y2="${fmt(g.reference.y)}" stroke="#cbd5e1" stroke-dasharray="4 4"/>`;
}

export function referenceText(g, right) {
  if (!g.reference) return "";
  return `<text x="${right - 4}" y="${fmt(g.reference.y - 5)}" text-anchor="end" font-size="11" fill="#6b7280">d1.3 alone</text>`;
}

export function linksSvg(g) {
  return g.links
    .filter((l) => l.y2 > l.y1)
    .map(
      (l) =>
        `<line x1="${fmt(l.x)}" y1="${fmt(l.y1)}" x2="${fmt(l.x)}" y2="${fmt(l.y2)}" stroke="#d1d5db"/>`,
    );
}

export function lowsSvg(g) {
  return g.points
    .filter((p) => p.low)
    .map((p) => {
      const color = statuses[p.status].color;
      return `<path d="M${fmt(p.x)} ${fmt(p.y + 7)} L${fmt(p.x)} ${fmt(p.y + 15)} M${fmt(p.x - 3)} ${fmt(p.y + 12)} L${fmt(p.x)} ${fmt(p.y + 15)} L${fmt(p.x + 3)} ${fmt(p.y + 12)}" fill="none" stroke="${color}" stroke-width="1.4"/><text x="${fmt(p.x + 7)}" y="${fmt(p.y + 16)}" font-size="11" fill="${color}">${p.score}</text>`;
    });
}

export function labelsSvg(g) {
  return g.slots.map((slot) => {
    const weight = slot.bold ? ' font-weight="700"' : "";
    return `<text x="${fmt(slot.x)}" y="${fmt(slot.labelY)}" text-anchor="end" font-size="11" fill="${slot.color}"${weight} transform="rotate(-45 ${fmt(slot.x)} ${fmt(slot.labelY)})">${xml(slot.name)}</text>`;
  });
}
