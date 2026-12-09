import { summarize } from "./metrics.mjs";
import { assert } from "./util.mjs";

/** The summary of relabelled rows: scores recomputed, every field the scoring does not produce carried over from the source summary (run fields added by `finishRun` or `combine`, each model's operational block). */
export function relabelSummary(source, rows, { bootstrap, seed }) {
  const fresh = summarize(rows, { bootstrap, seed });
  for (const id of Object.keys(fresh.models)) {
    const operational = source.models?.[id]?.operational;
    assert(operational, `${id}: the source summary has no operational block.`);
    fresh.models[id].operational = operational;
  }
  const carried = Object.entries(source).filter(([key]) => !(key in fresh));
  // A baseline's self-test warning replaces the generic one `summarize` writes.
  const warning = source.warning ?? fresh.warning;
  return { ...fresh, warning, ...Object.fromEntries(carried) };
}
