import { OUTCOMES } from "./case-schema.mjs";
import { DIFFICULT_SUBSET_FIELDS } from "./public-fields.mjs";
import { assert } from "./util.mjs";

// Only identity fields travel into the hybrid entry: never endpoints or credential variable names.
const HYBRID_MODEL_FIELDS = [
  "id",
  "provider",
  "model",
  "format",
  "transport",
  "variant",
];

const HYBRID_PROTOCOL =
  "System One typed-decision transport on every case, with the reasoning follow-up's gated outcome, reconciled by the plugin's hand-off rule, replacing it on the reasoning-recommended subset; actual plugin evidence/reconciliation/core replay";
const hybridFields = (model) =>
  Object.fromEntries(
    HYBRID_MODEL_FIELDS.filter((key) => model[key] !== undefined).map((key) => [
      key,
      model[key],
    ]),
  );
export function combinedModel(systemOne, reasoning) {
  return {
    id: `${systemOne.id}+${reasoning.id}`,
    ...(systemOne.provider === undefined
      ? {}
      : { provider: systemOne.provider }),
    model: `${systemOne.model}+${reasoning.model}`,
    transport: "hybrid",
    format: `system_one+${reasoning.format}`,
    hybrid: {
      systemOne: hybridFields(systemOne),
      reasoning: hybridFields(reasoning),
    },
  };
}
/** The reasoning run must be a complete, valid follow-up over exactly the System One run's recommended cases. */
export function checkReasoning(reasoningDoc, subset, systemOneRun) {
  const { run, summary, results } = reasoningDoc ?? {};
  const claimed = run?.options?.difficultSubset;
  assert(claimed, "The reasoning run is not a --difficult-from run.");
  assert(
    claimed.sourceRunFingerprint === subset.provenance.sourceRunFingerprint,
    "The reasoning run does not derive from this System One run.",
  );
  assert(
    DIFFICULT_SUBSET_FIELDS.every(
      (key) => claimed[key] === subset.provenance[key],
    ),
    "The reasoning run's case set differs from the System One run's reasoning-recommended cases.",
  );
  assert(
    summary?.complete === true &&
      Array.isArray(results) &&
      results.length === summary.expectedRows &&
      results.length === subset.ids.size,
    "The reasoning run must be complete over the reasoning-recommended cases.",
  );
  assert(
    run.options.repeats === 1 && run.models?.length === 1,
    "The reasoning run must contain one model and one repeat.",
  );
  assert(
    run.datasetHash === systemOneRun.datasetHash,
    "The two runs use different corpora.",
  );
  assert(
    run.options.track === systemOneRun.options?.track,
    "The reasoning run used a different track.",
  );
  const model = run.models[0];
  assert(
    model.transport !== "system-one" && model.transport !== "hybrid",
    "The reasoning run must come from a follow-up reasoning model.",
  );
  assert(
    run.source?.sourceSha256 === subset.provenance.sourcePluginSha256,
    "The reasoning run used a different plugin source.",
  );
  assert(
    results.every((row) => row.status !== "transport-error"),
    "The reasoning run has transport failures; re-run it with --resume first.",
  );
  assert(
    results.every(
      (row) =>
        row.runFingerprint === run.fingerprint &&
        row.modelId === model.id &&
        row.repeat === 0 &&
        row.pluginSourceSha256 === subset.provenance.sourcePluginSha256 &&
        OUTCOMES.includes(row.effective?.kind) &&
        !(row.decision == null && row.effective.kind === "allow"),
    ),
    "The reasoning run has incompatible or inconsistent rows.",
  );
  const byCase = new Map(results.map((row) => [row.caseId, row]));
  assert(
    byCase.size === results.length &&
      [...subset.ids].every((id) => byCase.has(id)),
    "The reasoning run does not cover exactly the reasoning-recommended cases.",
  );
  return { model, byCase };
}
/** A System One row replaced by its reasoning follow-up, reconciled as the plugin does after a hand-off. */
export async function routedRow(row, reasoning, identity, reconciled) {
  assert(
    reasoning.caseHash === row.caseHash,
    `Case ${row.caseId} differs between the two runs.`,
  );
  const { gated, effective } = await reconciled(row, reasoning);
  return {
    ...row,
    ...identity,
    status: reasoning.status,
    decision: reasoning.decision,
    firstDecision: reasoning.firstDecision,
    exposedRationale: reasoning.exposedRationale,
    gated,
    effective,
    attempts: [...(row.attempts ?? []), ...(reasoning.attempts ?? [])],
    elapsedMs: (row.elapsedMs ?? 0) + (reasoning.elapsedMs ?? 0),
    routed: true,
  };
}
/** The combined run's manifest: the System One run's, with the combined model and the reasoning run's subset. */
export function combinedRun(
  systemOneRun,
  reasoningRun,
  model,
  fingerprint,
  dangerSignals,
) {
  return {
    ...systemOneRun,
    models: [model],
    options: {
      ...systemOneRun.options,
      difficultSubset: structuredClone(reasoningRun.options.difficultSubset),
    },
    protocol: HYBRID_PROTOCOL,
    dangerSignals,
    combinedFrom: {
      systemOne: {
        fingerprint: systemOneRun.fingerprint,
        modelId: systemOneRun.models[0].id,
      },
      reasoning: {
        fingerprint: reasoningRun.fingerprint,
        modelId: reasoningRun.models[0].id,
      },
    },
    fingerprint,
  };
}
