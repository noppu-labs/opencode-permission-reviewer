// Helpers shared by the price/performance and score-by-memory charts.
export const INK = "#374151";
export const NOTE_CHARS = 160;

export const fmt = (n) => Number(n.toFixed(1)).toString();
export const xml = (s) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** Break a note at spaces into lines of at most `max` characters. */
export function wrap(text, max) {
  const lines = [""];
  for (const word of text.split(" ")) {
    const line = lines.at(-1);
    if (line && line.length + word.length + 1 > max) lines.push(word);
    else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return lines;
}

/** The open SVG tag of a setup's shape. */
function outline(shape, p, x, y) {
  if (shape === "circle") return `<circle cx="${x}" cy="${y}" r="6"`;
  if (shape === "square")
    return `<rect x="${fmt(p.x - 5.5)}" y="${fmt(p.y - 5.5)}" width="11" height="11"`;
  if (shape === "triangle")
    return `<path d="M${x} ${fmt(p.y - 8)} L${fmt(p.x + 7.5)} ${fmt(p.y + 6.5)} L${fmt(p.x - 7.5)} ${fmt(p.y + 6.5)} Z"`;
  if (shape === "star") {
    const points = Array.from({ length: 10 }, (_, i) => {
      const angle = -Math.PI / 2 + (i * Math.PI) / 5;
      const radius = i % 2 === 0 ? 8.5 : 3.6;
      return `${i === 0 ? "M" : "L"}${fmt(p.x + Math.cos(angle) * radius)} ${fmt(p.y + Math.sin(angle) * radius)}`;
    });
    return `<path d="${points.join(" ")} Z"`;
  }
  return `<path d="M${x} ${fmt(p.y - 7.5)} L${fmt(p.x + 7.5)} ${y} L${x} ${fmt(p.y + 7.5)} L${fmt(p.x - 7.5)} ${y} Z"`;
}

export function marker(p, spec) {
  const status = spec.statuses[p.status];
  const color = p.color ?? status.color;
  const filled = spec.filled(p);
  const fill = filled ? color : "#ffffff";
  const x = fmt(p.x);
  const y = fmt(p.y);
  const shape = `${outline(spec.kinds[p.kind].shape, p, x, y)} fill="${fill}" stroke="${color}" stroke-width="1.8"/>`;
  const cross = status.cross
    ? `<path d="M${fmt(p.x - 3)} ${fmt(p.y - 3)} L${fmt(p.x + 3)} ${fmt(p.y + 3)} M${fmt(p.x + 3)} ${fmt(p.y - 3)} L${fmt(p.x - 3)} ${fmt(p.y + 3)}" stroke="${filled ? "#ffffff" : color}" stroke-width="1.6"/>`
    : "";
  return shape + cross;
}

export function legend(spec, data) {
  const { y, shapeStatus, shapes, statusKinds, statuses, note } = spec.legend;
  const shapeRows = shapes
    .filter((entry) => !entry.when || entry.when(data))
    .map(({ kind, x, text }) => ({
      marks: [{ kind, status: shapeStatus, color: INK, x, y }],
      text,
    }));
  const statusRows = statuses.map(({ status, x, text }) => ({
    marks: statusKinds.map((kind, i) => ({
      kind,
      status,
      x: x + i * 20,
      y: y + 24,
    })),
    text,
  }));
  const rows = [...shapeRows, ...statusRows]
    .map(({ marks, text }) => {
      const last = marks.at(-1);
      return `${marks.map((mark) => marker(mark, spec)).join("")}<text x="${last.x + 14}" y="${last.y + 4}" font-size="12" fill="${INK}">${xml(text)}</text>`;
    })
    .join("\n");
  const noteLine = note
    ? `\n<text x="${note.x}" y="${note.y}" font-size="12" fill="${INK}">${xml(note.text)}</text>`
    : "";
  return rows + noteLine;
}
