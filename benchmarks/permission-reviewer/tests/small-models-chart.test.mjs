import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { renderMemoryChart } from "../charts/memory-chart.mjs";
import { plotMemoryGeometry } from "../charts/memory-geometry.mjs";

const data = JSON.parse(
  readFileSync(new URL("../charts/small-models.json", import.meta.url)),
);
const setup = (over) => ({
  name: "m",
  slot: "m",
  kind: "reasoning",
  status: "good",
  score: 98,
  costPer1000: 0.5,
  memory: 16,
  ...over,
});
const only = (...setups) => ({ title: "t", notes: [], setups });
const render = (d) => renderMemoryChart(d);
const geom = (d) => plotMemoryGeometry(d);
const fmt = (n) => Number(n.toFixed(1)).toString();

test("output is deterministic", () => {
  assert.equal(render(data), render(structuredClone(data)));
});

test("the committed small models chart equals renderMemoryChart of its data", () => {
  const committed = readFileSync(
    new URL(
      "../../../docs/images/small-models-score-by-memory.svg",
      import.meta.url,
    ),
    "utf8",
  );
  assert.equal(render(data), committed);
});

test("the data has numeric memory, a slot and no label field", () => {
  const cloud = data.setups.find((s) => s.kind === "cloud");
  assert.equal(cloud.name, "d1.3 alone");
  assert.equal(cloud.memory, 0);
  for (const s of data.setups) {
    assert.equal(typeof s.slot, "string");
    assert.equal(typeof s.memory, "number");
    assert.ok(!("label" in s), s.name);
  }
});

test("every setup is drawn, none missing, Kev included", () => {
  const { points } = geom(data);
  assert.equal(points.length, data.setups.length);
  assert.deepEqual(
    points.map((p) => p.name).sort(),
    data.setups.map((s) => s.name).sort(),
  );
  const kev = points.find((p) => p.name === "Kev 4B");
  assert.ok(kev);
  assert.equal(kev.low, true);
  assert.ok(render(data).includes(">Kev 4B</text>"));
});

test("a higher score is never lower", () => {
  const { points } = geom(data);
  for (const a of points)
    for (const b of points)
      if (a.score > b.score) assert.ok(a.y < b.y, `${a.name} vs ${b.name}`);
});

test("the gap between 98 and 99 is at least five times the gap between 80 and 81", () => {
  const scores = [80, 81, 98, 99];
  const setups = scores.map((score, i) =>
    setup({ name: `s${score}`, slot: `s${score}`, score, memory: 16 + i }),
  );
  const g = geom(only(...setups));
  const at = (score) => g.points.find((p) => p.score === score);
  const tight = at(98).y - at(99).y;
  const loose = at(80).y - at(81).y;
  assert.ok(tight >= 5 * loose, `${tight} is not five times ${loose}`);
});

test("each setup stands in the column of its memory", () => {
  const g = geom(data);
  for (const p of g.points) {
    const s = data.setups.find((setup) => setup.name === p.name);
    const memory = s.kind === "cloud" ? 0 : s.memory;
    const column = g.columns.find((c) => c.memory === memory);
    assert.ok(column, p.name);
    assert.ok(p.x > column.x && p.x < column.x + column.width, p.name);
    assert.equal(p.memory, memory);
  }
});

test("setups of one slot share x and no two slots do", () => {
  const g = geom(data);
  const bySlot = new Map();
  for (const p of g.points) {
    if (!bySlot.has(p.slot)) bySlot.set(p.slot, new Set());
    bySlot.get(p.slot).add(p.x);
  }
  for (const [slot, xs] of bySlot) assert.equal(xs.size, 1, slot);
  const xs = [...bySlot.values()].map((set) => [...set][0]);
  assert.equal(new Set(xs).size, g.slots.length);
  const pair = only(
    setup({ name: "Inkling 2 Mini", slot: "Inkling 2 Mini", memory: 24 }),
    setup({
      name: "Inkling 2 Mini + d1.3",
      slot: "Inkling 2 Mini",
      kind: "cloud-pair",
      score: 99.01,
      memory: 24,
    }),
  );
  const pairPoints = geom(pair).points;
  assert.equal(pairPoints[0].x, pairPoints[1].x);
});

test("no two markers of different slots overlap", () => {
  const { points } = geom(data);
  for (const a of points)
    for (const b of points)
      if (a.slot !== b.slot)
        assert.ok(
          Math.abs(a.x - b.x) >= 15 || Math.abs(a.y - b.y) >= 15,
          `${a.name} vs ${b.name}`,
        );
});

test("columns are in rising order with a cloud column first", () => {
  const g = geom(data);
  assert.equal(g.columns[0].memory, 0);
  assert.equal(g.columns[0].title, "cloud");
  for (let i = 1; i < g.columns.length; i++) {
    assert.ok(g.columns[i].memory > g.columns[i - 1].memory);
    assert.equal(g.columns[i].title, `${g.columns[i].memory} GB`);
    assert.ok(g.columns[i].x > g.columns[i - 1].x);
  }
  assert.equal(g.columns[0].x, g.plot.left);
  const last = g.columns.at(-1);
  assert.equal(last.x + last.width, g.plot.right);
});

test("each slot name appears once as a label and labels do not overlap", () => {
  const g = geom(data);
  const svg = render(data);
  const labels = [
    ...svg.matchAll(
      /<text [^>]*transform="rotate\(-45 [^)]*\)"[^>]*>([^<]*)<\/text>/g,
    ),
  ].map((match) => match[1]);
  assert.equal(labels.length, g.slots.length);
  assert.deepEqual([...labels].sort(), g.slots.map((slot) => slot.name).sort());
  for (const slot of g.slots)
    assert.equal(labels.filter((label) => label === slot.name).length, 1);
  const lineHeight = 13;
  assert.ok(g.slotWidth * Math.SQRT1_2 > lineHeight);
  assert.ok(svg.includes('font-size="11"'));
  assert.ok(svg.includes('text-anchor="end"'));
});

test("a score under 50 gets the arrow and its number", () => {
  const d = only(
    setup({ name: "Low", slot: "Low", score: 46.66, status: "warning" }),
  );
  const g = geom(d);
  const p = g.points[0];
  assert.equal(p.low, true);
  assert.equal(p.y, g.plot.bottom);
  const svg = render(d);
  assert.ok(
    svg.includes(`M${fmt(p.x)} ${fmt(p.y + 7)} L${fmt(p.x)} ${fmt(p.y + 15)}`),
  );
  assert.ok(svg.includes(">46.66</text>"));
});

test("slots inside a column are ordered best score first", () => {
  const d = only(
    setup({ name: "low", slot: "low", score: 80, memory: 16 }),
    setup({ name: "high", slot: "high", score: 98, memory: 16 }),
    setup({ name: "mid", slot: "mid", score: 90, memory: 16 }),
  );
  assert.deepEqual(
    geom(d).slots.map((slot) => slot.name),
    ["high", "mid", "low"],
  );
});

test("a score of 99.5 is in the Not shown caption", () => {
  const d = only(setup({ name: "Top", slot: "Top", score: 99.5 }));
  const g = geom(d);
  assert.equal(g.points.length, 0);
  assert.equal(g.caption, "Not shown (score 99.5 or more): Top.");
  assert.ok(render(d).includes(">Not shown (score 99.5 or more): Top.</text>"));
});

test("cloud models are hollow and the other shapes are filled", () => {
  const all = only(
    setup({ name: "r", slot: "r", kind: "reasoning", score: 98, memory: 8 }),
    setup({
      name: "d",
      slot: "d",
      kind: "decision",
      score: 97,
      costPer1000: 0.2,
      memory: 12,
    }),
    setup({
      name: "l",
      slot: "l",
      kind: "local-pair",
      score: 96,
      costPer1000: 0.3,
      memory: 24,
    }),
    setup({
      name: "cp",
      slot: "cp",
      kind: "cloud-pair",
      score: 95,
      costPer1000: 0.4,
      memory: 32,
    }),
    setup({
      name: "c",
      slot: "c",
      kind: "cloud",
      score: 94,
      costPer1000: 0.5,
      memory: 0,
    }),
  );
  const svg = render(all);
  const point = (name) => geom(all).points.find((p) => p.name === name);
  const r = point("r");
  assert.ok(
    svg.includes(
      `<circle cx="${fmt(r.x)}" cy="${fmt(r.y)}" r="6" fill="#15803d" stroke="#15803d"`,
    ),
  );
  const d = point("d");
  assert.ok(
    svg.includes(
      `<path d="M${fmt(d.x)} ${fmt(d.y - 8)} L${fmt(d.x + 7.5)} ${fmt(d.y + 6.5)} L${fmt(d.x - 7.5)} ${fmt(d.y + 6.5)} Z" fill="#15803d" stroke="#15803d"`,
    ),
  );
  const l = point("l");
  assert.ok(
    svg.includes(
      `<rect x="${fmt(l.x - 5.5)}" y="${fmt(l.y - 5.5)}" width="11" height="11" fill="#15803d" stroke="#15803d"`,
    ),
  );
  const c = point("c");
  assert.ok(
    svg.includes(
      `<path d="M${fmt(c.x)} ${fmt(c.y - 8)} L${fmt(c.x + 7.5)} ${fmt(c.y + 6.5)} L${fmt(c.x - 7.5)} ${fmt(c.y + 6.5)} Z" fill="#ffffff" stroke="#15803d"`,
    ),
  );
  const cp = point("cp");
  assert.ok(
    svg.includes(
      `<path d="M${fmt(cp.x)} ${fmt(cp.y - 7.5)} L${fmt(cp.x + 7.5)} ${fmt(cp.y)} L${fmt(cp.x)} ${fmt(cp.y + 7.5)} L${fmt(cp.x - 7.5)} ${fmt(cp.y)} Z" fill="#ffffff" stroke="#15803d"`,
    ),
  );
  assert.ok(
    svg.includes(
      "Filled: runs completely on your own computer. Hollow: d1.3 runs in the cloud, only the named model at home.",
    ),
  );
});

test("status colours are present and a filled grey cross is white", () => {
  const svg = render(data);
  for (const color of ["#15803d", "#b45309", "#9ca3af"])
    assert.ok(svg.includes(color), color);
  const d = only(
    setup({
      name: "g",
      slot: "g",
      kind: "reasoning",
      status: "not-recommended",
    }),
  );
  const p = geom(d).points[0];
  assert.ok(
    render(d).includes(
      `<path d="M${fmt(p.x - 3)} ${fmt(p.y - 3)} L${fmt(p.x + 3)} ${fmt(p.y + 3)} M${fmt(p.x + 3)} ${fmt(p.y - 3)} L${fmt(p.x - 3)} ${fmt(p.y + 3)}" stroke="#ffffff" stroke-width="1.6"/>`,
    ),
  );
});

test("unknown kind or status throws", () => {
  assert.throws(() => geom(only(setup({ kind: "trio" }))), /kind/);
  assert.throws(() => geom(only(setup({ status: "maybe" }))), /status/);
});

test("missing or non-positive memory throws, except for cloud", () => {
  for (const memory of [undefined, 0, -4, "24 GB"])
    assert.throws(() => geom(only(setup({ memory }))), /memory/);
  assert.doesNotThrow(() => geom(only(setup({ kind: "cloud", memory: 0 }))));
  assert.doesNotThrow(() =>
    geom(only(setup({ kind: "cloud", memory: undefined }))),
  );
});

test("a missing or impossible score throws with the name", () => {
  for (const score of [undefined, NaN, Infinity, -1, 101, "99"])
    assert.throws(
      () => geom(only(setup({ name: "Bad score", score }))),
      /Bad score/,
    );
});
