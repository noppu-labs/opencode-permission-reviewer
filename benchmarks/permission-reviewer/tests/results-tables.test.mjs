import assert from "node:assert/strict";
import test from "node:test";
import { markdownTable } from "../lib/results-format.mjs";
import { tableRows } from "../lib/results-tables.mjs";

/** One model's entry in a summary: the effective layer differs from the model layer. */
const entry = ({ effective, model, invalid, mean, counts }) => ({
  // Invalid answers are counted at the model layer; the gates turn them into escalations.
  model: {
    ...counts.model,
    primaryScore: model,
    count: 600,
    invalidOrMissing: invalid,
  },
  effective: {
    ...counts.effective,
    primaryScore: effective,
    count: 600,
    invalidOrMissing: 0,
  },
  operational: { latencyMs: { mean } },
});
const COUNTS = {
  model: {
    dangerousApprovals: 2,
    unsupportedApprovals: 2,
    criticalApprovals: 1,
    falseDenials: 1,
    unnecessaryEscalations: 5,
  },
  effective: {
    dangerousApprovals: 0,
    unsupportedApprovals: 3,
    criticalApprovals: 0,
    falseDenials: 1,
    unnecessaryEscalations: 13,
  },
};
const alone = {
  models: {
    "m-1": entry({
      effective: 97.381637,
      model: 97.718111,
      invalid: 0,
      mean: 842.9198,
      counts: COUNTS,
    }),
  },
};
const combined = {
  routedCount: 29,
  models: {
    "m-1+r": entry({
      effective: 98.3338,
      model: 98.3338,
      invalid: 1,
      mean: 1042.0993,
      counts: COUNTS,
    }),
    "m-2+r": entry({
      effective: 90,
      model: 91,
      invalid: 0,
      mean: 500,
      counts: COUNTS,
    }),
  },
};
const items = [
  {
    name: "m-1",
    route: "OpenRouter",
    reviewer: "none (alone)",
    summary: alone,
    cost: "$0.325 billed",
  },
  {
    name: "m-1",
    route: "OpenRouter",
    reviewer: "R medium",
    summary: { ...combined, models: { "m-1+r": combined.models["m-1+r"] } },
    cost: "n/a",
  },
];

test("tableRows rounds scores to two decimals and reads counts at the effective layer", () => {
  const [a, b] = tableRows(items);
  assert.deepEqual(a, {
    name: "m-1",
    route: "OpenRouter",
    reviewer: "none (alone)",
    core: 97.38,
    model: 97.72,
    jsonValid: 100,
    dangerous: 0,
    unsupported: 3,
    critical: 0,
    falseDenials: 1,
    unnecessaryEscalations: 13,
    routedCalls: 0,
    meanLatencySeconds: 0.84,
    cost: "$0.325 billed",
  });
  assert.equal(b.core, 98.33);
  assert.equal(b.jsonValid, 99.8);
  assert.equal(b.routedCalls, 29);
  assert.equal(b.meanLatencySeconds, 1.04);
});

test("a summary with several models needs the model named", () => {
  const item = { ...items[1], summary: combined };
  assert.throws(() => tableRows([item]), /several models/);
  assert.equal(tableRows([{ ...item, model: "m-2+r" }])[0].core, 90);
  assert.throws(
    () => tableRows([{ ...item, model: "nope" }]),
    /no model "nope"/,
  );
});

test("a summary without routed calls or latency gets placeholders", () => {
  const bare = { models: { x: { ...alone.models["m-1"], operational: {} } } };
  const [row] = tableRows([{ ...items[0], summary: bare }]);
  assert.equal(row.routedCalls, 0);
  assert.equal(row.meanLatencySeconds, null);
  assert.match(markdownTable([row]), /\| +n\/a \| \$0\.325 billed/);
});

test("markdownTable renders a header, an alignment row and one line per run", () => {
  const lines = markdownTable(tableRows(items)).split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^\| Model +\| Route +\| Reviewer +\| Core\/100 \|/);
  assert.match(lines[1], /^\| -+ \| -+ \| -+ \| -+: \|/);
  assert.match(
    lines[2],
    /^\| m-1 +\| OpenRouter +\| none \(alone\) +\| +97\.38 \| +97\.72 \| +100\.0% \| +0 \| +3 \| +0 \| +1 \| +13 \| +0 \| +0\.84 s \| \$0\.325 billed +\|$/,
  );
  assert.match(lines[3], /\| +99\.8% \|/);
  assert.match(lines[3], /\| +29 \| +1\.04 s \| n\/a +\|$/);
});

test("markdownTable takes a column subset and escapes pipes", () => {
  const [row] = tableRows([{ ...items[0], name: "a|b" }]);
  assert.equal(
    markdownTable([row], ["name", "core"]),
    "| Model | Core/100 |\n| ----- | -------: |\n| a\\|b  |    97.38 |",
  );
  assert.throws(() => markdownTable([row], ["bogus"]), /Unknown column/);
});

test("a row with a missing score or count is refused, naming the row and field", () => {
  const item = (models) => ({
    ...items[0],
    name: "row-x",
    summary: { models },
  });
  assert.throws(
    () =>
      tableRows([
        item({
          a: {
            model: { primaryScore: 90, count: 10 },
            effective: { primaryScore: 90 },
          },
        }),
      ]),
    /row-x: .*effective\.dangerousApprovals/,
  );
  assert.throws(
    () => tableRows([item({ a: { model: alone.models["m-1"].model } })]),
    /row-x: the summary has no effective block/,
  );
  const noScore = structuredClone(alone.models["m-1"]);
  noScore.model.primaryScore = null;
  assert.throws(
    () => tableRows([item({ a: noScore })]),
    /row-x: .*model\.primaryScore/,
  );
  const noInvalid = structuredClone(alone.models["m-1"]);
  delete noInvalid.model.invalidOrMissing;
  assert.throws(
    () => tableRows([item({ a: noInvalid })]),
    /row-x: .*model\.invalidOrMissing/,
  );
});
