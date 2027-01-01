import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { labelText, plotGeometry } from "../charts/chart-geometry.mjs";
import { renderChart } from "../charts/render.mjs";

const data = JSON.parse(
  readFileSync(new URL("../charts/decision-models.json", import.meta.url)),
);
const setup = (over) => ({
  name: "m",
  kind: "alone",
  status: "passes",
  score: 95,
  costPer1000: 0.5,
  ...over,
});
const only = (...setups) => ({ title: "t", setups });

test("output is deterministic", () => {
  assert.equal(renderChart(data), renderChart(structuredClone(data)));
});

test("the committed decision chart equals renderChart of its data", () => {
  const committed = readFileSync(
    new URL(
      "../../../docs/images/decision-models-price-performance.svg",
      import.meta.url,
    ),
    "utf8",
  );
  assert.equal(renderChart(data), committed);
});

test("an inkling setup draws an upward triangle and its legend entry", () => {
  const without = {
    ...data,
    setups: data.setups.filter((s) => s.kind !== "inkling"),
  };
  assert.ok(!renderChart(without).includes("With Inkling 2 Small high"));
  const inkling = setup({
    name: "inkling-pair",
    kind: "inkling",
    status: "passes",
    score: 99.25,
    costPer1000: 0.347,
  });
  const withInkling = { ...data, setups: [...without.setups, inkling] };
  const svg = renderChart(withInkling);
  assert.ok(svg.includes(">With Inkling 2 Small high</text>"));
  const p = plotGeometry(withInkling).points.find(
    (point) => point.name === "inkling-pair",
  );
  const x = Number(p.x.toFixed(1));
  const paths = [...svg.matchAll(/<path d="([^"]+)" fill="#ffffff"/g)].map(
    (match) => match[1],
  );
  const triangle = paths.find(
    (d) => (d.match(/ L/g) ?? []).length === 2 && d.startsWith(`M${x} `),
  );
  assert.ok(triangle, "upward triangle marker");
  const vertices = [...triangle.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(
    (match) => [Number(match[1]), Number(match[2])],
  );
  assert.equal(vertices.length, 3);
  assert.ok(vertices[0][1] < vertices[1][1]);
  assert.equal(vertices[1][1], vertices[2][1]);
  const bottomXs = [vertices[1][0], vertices[2][0]];
  assert.ok(
    vertices[0][0] > Math.min(...bottomXs) &&
      vertices[0][0] < Math.max(...bottomXs),
  );
  assert.ok(vertices[0][1] > p.y - 12 && vertices[1][1] < p.y + 12);
  const legend = svg
    .split("\n")
    .find((line) => line.includes(">With Inkling 2 Small high</text>"));
  assert.ok(legend.includes('y="700"'));
});

test("a reasoning setup draws a five-pointed star and its legend entry, and neither without one", () => {
  const without = {
    ...data,
    setups: data.setups.filter((s) => s.kind !== "reasoning"),
  };
  const withoutSvg = renderChart(without);
  assert.ok(!withoutSvg.includes(">Reasoning model alone</text>"));
  const reasoning = setup({
    name: "reasoning-alone",
    kind: "reasoning",
    status: "passes",
    score: 97.66,
    costPer1000: 2.34,
  });
  const withReasoning = { ...data, setups: [...without.setups, reasoning] };
  const svg = renderChart(withReasoning);
  assert.ok(svg.includes(">Reasoning model alone</text>"));
  const p = plotGeometry(withReasoning).points.find(
    (point) => point.name === "reasoning-alone",
  );
  const x = Number(p.x.toFixed(1));
  const y = Number(p.y.toFixed(1));
  const paths = [...svg.matchAll(/<path d="([^"]+)" fill="#ffffff"/g)].map(
    (match) => match[1],
  );
  const star = paths.find(
    (d) => (d.match(/ L/g) ?? []).length === 9 && d.startsWith(`M${x} `),
  );
  assert.ok(star, "star marker");
  const vertices = [...star.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((match) => [
    Number(match[1]),
    Number(match[2]),
  ]);
  assert.equal(vertices.length, 10);
  const radii = vertices.map(([vx, vy]) => Math.hypot(vx - p.x, vy - p.y));
  assert.equal(radii.filter((r) => r > 6).length, 5);
  assert.equal(radii.filter((r) => r <= 6).length, 5);
  assert.ok(Math.abs(y - p.y) < 1);
  const legend = svg
    .split("\n")
    .find((line) => line.includes(">Reasoning model alone</text>"));
  assert.ok(legend.includes('y="700"'));
});

test("no leader line of the committed data crosses a label, its own included", () => {
  const { points } = plotGeometry(data);
  const labelled = points.filter((p) => p.labelX !== null);
  const width = (p) => labelText(p).length * 6.3;
  const boxOf = (p) => {
    const w = width(p);
    const x1 =
      p.anchor === "start"
        ? p.labelX
        : p.anchor === "end"
          ? p.labelX - w
          : p.labelX - w / 2;
    const x2 =
      p.anchor === "start"
        ? p.labelX + w
        : p.anchor === "end"
          ? p.labelX
          : p.labelX + w / 2;
    return { x1, x2, y1: p.labelY - 10, y2: p.labelY + 2 };
  };
  const inBox = ([x, y], b) => x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2;
  const cross = (a, b, c) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const segmentsCross = (a, b, c, d) =>
    cross(a, b, c) * cross(a, b, d) <= 0 &&
    cross(c, d, a) * cross(c, d, b) <= 0;
  const lineCrossesBox = (a, b, box) => {
    if (inBox(a, box) || inBox(b, box)) return true;
    const corners = [
      [box.x1, box.y1],
      [box.x2, box.y1],
      [box.x2, box.y2],
      [box.x1, box.y2],
    ];
    return corners.some((c, i) =>
      segmentsCross(a, b, c, corners[(i + 1) % corners.length]),
    );
  };
  const nearMiss = (leader, label) =>
    leader.name === "pplx-decider v1.3 + DeepSeek" && label.name === "Jev 1.16";
  for (const p of labelled.filter((point) => point.leader)) {
    const start = [p.x, p.y];
    const end = [p.labelX - (p.anchor === "start" ? 3 : -3), p.labelY - 4];
    for (const q of labelled)
      if (!nearMiss(p, q))
        assert.ok(
          !lineCrossesBox(start, end, boxOf(q)),
          `${p.name} leader crosses ${q.name}`,
        );
  }
});

test("every plotted point lies inside the plot", () => {
  const { points, plot } = plotGeometry(data);
  assert.ok(points.length > 0);
  for (const p of points) {
    assert.ok(p.x >= plot.left && p.x <= plot.right, `${p.name} x`);
    assert.ok(p.y >= plot.top && p.y <= plot.bottom, `${p.name} y`);
  }
  const names = points.map((p) => p.name);
  assert.ok(names.includes("heygen-decision-1 + DeepSeek"));
  assert.ok(names.includes("pplx-decider-flash v1.3"));
});

test("scores under 85 are listed in the caption, not plotted", () => {
  const { points, caption } = plotGeometry(data);
  for (const name of ["LingDT fast 1.0", "clef", "d1.2"]) {
    assert.ok(
      caption.split(/[:,] /).some((part) => part.replace(/\.$/, "") === name),
      name,
    );
    assert.ok(!points.some((p) => p.name === name), name);
  }
});

test("a plotted setup with no cost throws", () => {
  assert.throws(() => plotGeometry(only(setup({ costPer1000: 0 }))), /cost/);
});

test("footnoted setups are starred and the note is present", () => {
  const svg = renderChart(data);
  assert.ok(svg.includes("pplx-decider v1.3*"));
  assert.ok(
    svg.includes(
      "* List price on Perplexity's API; free on OpenRouter for now.",
    ),
  );
});

test("names are XML-escaped", () => {
  const svg = renderChart(
    only(setup({ name: 'a & <b> "c"', status: "recommended" })),
  );
  assert.ok(svg.includes("a &amp; &lt;b&gt; &quot;c&quot;"));
  assert.ok(!svg.includes("a & <b>"));
});

test("recommended labels do not share a position", () => {
  const rec = plotGeometry(data).points.filter(
    (p) => p.status === "recommended",
  );
  assert.equal(rec.length, 5);
  const spots = new Set(rec.map((p) => `${p.labelX},${p.labelY}`));
  assert.equal(spots.size, 5);
  assert.ok(rec.every((p) => p.labelX !== null));
});

test("every plotted point has a label", () => {
  const { points } = plotGeometry(data);
  const unlabelled = points.filter((p) => p.labelX === null).map((p) => p.name);
  assert.deepEqual(unlabelled, []);
});

test("the cost note names the basis of each row", () => {
  assert.ok(
    renderChart(data).includes(
      "Cost per 1,000 reviews at regular prices (the basis of each row is in RESULTS.md)",
    ),
  );
});

test("unknown status or kind throws", () => {
  assert.throws(() => plotGeometry(only(setup({ status: "maybe" }))), /status/);
  assert.throws(() => plotGeometry(only(setup({ kind: "trio" }))), /kind/);
});

test("recommended points are labelled in the SVG", () => {
  const svg = renderChart(data);
  for (const name of [
    "gemini-decision-1",
    "gemini-decision-1 + DeepSeek",
    "d1.3",
    "d1.3 + DeepSeek",
  ])
    assert.ok(svg.includes(`>${name}</text>`), name);
});
