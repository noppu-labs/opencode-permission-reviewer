import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { plotGeometry } from "../charts/chart-geometry.mjs";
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
  assert.equal(rec.length, 4);
  const spots = new Set(rec.map((p) => `${p.labelX},${p.labelY}`));
  assert.equal(spots.size, 4);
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
      "Cost per 1,000 reviews at regular prices, without temporary discounts (the basis of each row is in RESULTS.md)",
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
