import { resolve } from "node:path";
import { writeCombined } from "./combine-output.mjs";
import { checkReasoning, combinedModel } from "./combine-reasoning.mjs";
import { summarize } from "./metrics.mjs";
import { systemOneDifficultSubset } from "./subsets.mjs";
import { assert, readJSON, sha256 } from "./util.mjs";

const HYBRID_RUN_MODE = "system-one-hybrid-core-replay";
const HYBRID_PROTOCOL =
  "System One typed-decision transport on every case, with the reasoning follow-up's gated outcome replacing it on the reasoning-recommended subset; actual plugin evidence/reconciliation/core replay";
function routedRow(row, reasoning, identity) {
  assert(
    reasoning.caseHash === row.caseHash,
    `Case ${row.caseId} differs between the two runs.`,
  );
  return {
    ...row,
    ...identity,
    status: reasoning.status,
    decision: reasoning.decision,
    firstDecision: reasoning.firstDecision,
    exposedRationale: reasoning.exposedRationale,
    gated: reasoning.gated,
    effective: reasoning.effective,
    attempts: [...(row.attempts ?? []), ...(reasoning.attempts ?? [])],
    elapsedMs: (row.elapsedMs ?? 0) + (reasoning.elapsedMs ?? 0),
    routed: true,
  };
}
const sumOf = (...values) =>
  values.every(Number.isFinite) ? values.reduce((s, v) => s + v, 0) : null;

/** Merge a System One run with its --difficult-from reasoning run into one run document. */
export function combineRuns(
  systemOneDoc,
  reasoningDoc,
  { bootstrap = 500, seed = 17 } = {},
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
  );
  const reasoningRun = reasoningDoc.run;
  assert(
    reasoningRun.datasetHash === systemOneRun.datasetHash,
    "The two runs use different corpora.",
  );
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
  const results = systemOneDoc.results.map((row) =>
    byCase.has(row.caseId)
      ? routedRow(row, byCase.get(row.caseId), identity)
      : { ...row, ...identity },
  );
  const summary = summarize(results, { bootstrap, seed });
  const routedCount = results.filter((row) => row.routed).length;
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
  const run = {
    ...systemOneRun,
    models: [model],
    options: {
      ...systemOneRun.options,
      difficultSubset: structuredClone(reasoningRun.options.difficultSubset),
    },
    protocol: HYBRID_PROTOCOL,
    combinedFrom: {
      systemOne: {
        fingerprint: systemOneRun.fingerprint,
        modelId: systemOneRun.models[0].id,
      },
      reasoning: {
        fingerprint: reasoningRun.fingerprint,
        modelId: reasoningModel.id,
      },
    },
    fingerprint,
  };
  return { run, summary, results };
}
const document = (path) => readJSON(resolve(path, "results.json"));
export async function combine(a, { bootstrap, seed }) {
  assert(
    a["system-one"] && a.reasoning && a.out,
    "Specify --system-one RUN, --reasoning RUN and --out RUN.",
  );
  const combined = combineRuns(
    await document(a["system-one"]),
    await document(a.reasoning),
    { bootstrap, seed },
  );
  await writeCombined(a.out, combined);
  console.log(
    `Combined run: ${resolve(a.out, "results.json")} (${combined.results.length} cases, ${combined.summary.routedCount} routed to reasoning).`,
  );
}
