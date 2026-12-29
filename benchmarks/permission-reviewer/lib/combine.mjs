import {
  checkReasoning,
  combinedModel,
  combinedRun,
  routedRow,
} from "./combine-reasoning.mjs";
import { summarize } from "./metrics.mjs";
import { systemOneDifficultSubset } from "./subsets.mjs";
import { sha256 } from "./util.mjs";

const HYBRID_RUN_MODE = "system-one-hybrid-core-replay";
const sumOf = (...values) =>
  values.every(Number.isFinite) ? values.reduce((s, v) => s + v, 0) : null;

/** Merge a System One run with its --difficult-from reasoning run into one run document; `reconcile` applies the plugin's hand-off rules to each routed case. */
export async function combineRuns(
  systemOneDoc,
  reasoningDoc,
  { reconcile, bootstrap = 500, seed = 17 },
) {
  const { run: systemOneRun, summary: systemOneSummary } = systemOneDoc;
  const subset = systemOneDifficultSubset(
    systemOneDoc,
    systemOneRun?.datasetHash,
    systemOneSummary?.expectedRows,
  );
  const { model: reasoningModel, byCase } = checkReasoning(
    reasoningDoc,
    subset,
    systemOneRun,
  );
  const reasoningRun = reasoningDoc.run;
  const model = combinedModel(systemOneRun.models[0], reasoningModel);
  const fingerprint = sha256([
    systemOneRun.fingerprint,
    reasoningRun.fingerprint,
  ]);
  const identity = {
    runFingerprint: fingerprint,
    modelId: model.id,
    model: model.model,
    profile: model.format,
    runMode: HYBRID_RUN_MODE,
  };
  const models = {
    systemOne: systemOneRun.models[0],
    reasoning: reasoningModel,
  };
  const reconciled = (row, reasoning) => reconcile(row, reasoning, models);
  const results = await Promise.all(
    systemOneDoc.results.map((row) =>
      byCase.has(row.caseId)
        ? routedRow(row, byCase.get(row.caseId), identity, reconciled)
        : { ...row, ...identity },
    ),
  );
  const summary = summarize(results, { bootstrap, seed });
  const routed = results.filter((row) => row.routed);
  const routedCount = routed.length;
  const dangerSignals = routed.every(
    (row) =>
      row.systemOneSignals !== undefined && row.systemOneSignals !== null,
  )
    ? "applied"
    : "not recorded";
  Object.assign(summary, {
    runFingerprint: fingerprint,
    complete: true,
    expectedRows: results.length,
    completedRows: results.length,
    routedCount,
    httpAttemptsTotal: sumOf(
      systemOneSummary.httpAttemptsTotal,
      reasoningDoc.summary.httpAttemptsTotal,
    ),
    interrupted: false,
    harnessErrors: [],
    source: systemOneSummary.source ?? systemOneRun.source,
    modelsConfig: [model],
  });
  const run = combinedRun(
    systemOneRun,
    reasoningRun,
    model,
    fingerprint,
    dangerSignals,
  );
  return { run, summary, results };
}
