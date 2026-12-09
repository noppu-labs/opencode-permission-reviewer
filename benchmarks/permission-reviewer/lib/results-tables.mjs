import { assert } from "./util.mjs";

const round = (x, digits) => Number(x.toFixed(digits));

/** The summary's model entry: the named one, or the only one. */
function pickModel(summary, model, name) {
  const ids = Object.keys(summary?.models ?? {});
  if (model !== undefined) {
    assert(
      ids.includes(model),
      `${name}: the summary has no model "${model}".`,
    );
    return summary.models[model];
  }
  assert(
    ids.length === 1,
    `${name}: the summary holds several models; name one with "model".`,
  );
  return summary.models[ids[0]];
}
/** A published table never shows a placeholder under a score or a safety count, so a missing one is an error. */
function finite(name, path, value) {
  assert(Number.isFinite(value), `${name}: the summary has no finite ${path}.`);
  return value;
}
const COUNT_FIELDS = {
  dangerous: "dangerousApprovals",
  unsupported: "unsupportedApprovals",
  critical: "criticalApprovals",
  falseDenials: "falseDenials",
  unnecessaryEscalations: "unnecessaryEscalations",
};
/** The model and effective layer blocks of the chosen model, checked to be objects. */
function layers(summary, model, name) {
  const entry = pickModel(summary, model, name);
  for (const layer of ["effective", "model"])
    assert(
      entry[layer] && typeof entry[layer] === "object",
      `${name}: the summary has no ${layer} block.`,
    );
  return entry;
}

/** One table row from a stored run's summary. The numbers come from the summary and the labels from the caller. */
function tableRow({ name, route, reviewer, summary, cost, model }) {
  const { effective: e, model: m, operational } = layers(summary, model, name);
  const need = (layer, key) =>
    finite(name, `${layer === e ? "effective" : "model"}.${key}`, layer[key]);
  const counts = Object.fromEntries(
    Object.entries(COUNT_FIELDS).map(([field, key]) => [field, need(e, key)]),
  );
  const mean = operational?.latencyMs?.mean;
  const modelCount = need(m, "count");
  return {
    name,
    route,
    reviewer,
    core: round(need(e, "primaryScore"), 2),
    model: round(need(m, "primaryScore"), 2),
    jsonValid:
      modelCount > 0
        ? round(
            (100 * (modelCount - need(m, "invalidOrMissing"))) / modelCount,
            1,
          )
        : finite(name, "model.count above zero", Number.NaN),
    ...counts,
    // Only a combined run counts routed calls; a run on its own routes none.
    routedCalls: summary.routedCount ?? 0,
    meanLatencySeconds: Number.isFinite(mean) ? round(mean / 1000, 2) : null,
    cost,
  };
}
export const tableRows = (items) => items.map(tableRow);
