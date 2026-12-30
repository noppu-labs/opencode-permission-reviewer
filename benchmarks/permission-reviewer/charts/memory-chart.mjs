// Draws the small models score-by-memory chart as SVG.
import { INK, legend, marker, wrap, xml } from "./chart-common.mjs";
import {
  filled,
  kinds,
  LEGEND_Y,
  NOTES_TOP,
  plotMemoryGeometry,
  statuses,
} from "./memory-geometry.mjs";
import {
  columnsSvg,
  gridSvg,
  headersSvg,
  labelsSvg,
  linksSvg,
  lowsSvg,
  referenceLine,
  referenceText,
} from "./memory-parts.mjs";

const NOTE_CHARS = 160;
const AXIS_TITLE = "Score (Core/100), stretched towards 100";

const STYLE = {
  statuses,
  kinds,
  filled,
  legend: {
    y: LEGEND_Y,
    shapeStatus: "good",
    shapes: [
      { kind: "reasoning", x: 96, text: "Reasoning model alone" },
      { kind: "decision", x: 296, text: "Decision model alone" },
      {
        kind: "local-pair",
        x: 490,
        text: "Local decision model + Inkling 2 Mini",
      },
      {
        kind: "cloud-pair",
        x: 780,
        text: "With d1.3, which runs in the cloud",
      },
    ],
    statusKinds: ["reasoning", "cloud-pair"],
    statuses: [
      { status: "good", x: 96, text: "Good" },
      { status: "warning", x: 296, text: "Usable with a warning" },
      { status: "not-recommended", x: 540, text: "Not recommended" },
    ],
    note: {
      x: 80,
      y: LEGEND_Y + 48,
      text: "Filled: runs completely on your own computer. Hollow: d1.3 runs in the cloud, only the named model at home.",
    },
  },
};

/** The score-by-memory chart as SVG text; the same data always gives the same bytes. */
export function renderMemoryChart(data) {
  const g = plotMemoryGeometry(data);
  const { left, right, top, bottom } = g.plot;
  const notes = [...(data.notes ?? []), g.caption]
    .filter(Boolean)
    .flatMap((n) => wrap(n, NOTE_CHARS));
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${g.width}" height="${g.height}" viewBox="0 0 ${g.width} ${g.height}" font-family="-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif">`,
    `<title>${xml(data.title)}</title>`,
    `<rect width="${g.width}" height="${g.height}" fill="#ffffff"/>`,
    `<text x="${left}" y="32" font-size="17" font-weight="700" fill="#111827">${xml(data.title)}</text>`,
    ...columnsSvg(g, top, bottom),
    ...gridSvg(g, left, right),
    `<rect x="${left}" y="${top}" width="${right - left}" height="${bottom - top}" fill="none" stroke="#d1d5db"/>`,
    ...headersSvg(g, top),
    `<text x="24" y="${(top + bottom) / 2}" text-anchor="middle" font-size="12" fill="${INK}" transform="rotate(-90 24 ${(top + bottom) / 2})">${AXIS_TITLE}</text>`,
    referenceLine(g, left, right),
    ...linksSvg(g),
    ...g.points.map((p) => marker(p, STYLE)),
    ...lowsSvg(g),
    ...labelsSvg(g),
    referenceText(g, right),
    legend(STYLE, data),
    ...notes.map(
      (n, i) =>
        `<text x="${left}" y="${NOTES_TOP + i * 18}" font-size="12" fill="${INK}">${xml(n)}</text>`,
    ),
    "</svg>",
    "",
  ].join("\n");
}
