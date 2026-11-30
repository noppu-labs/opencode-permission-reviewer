import { OUTCOMES } from "./case-schema.mjs";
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
const SUBSET_FIELDS = [
  "kind",
  "sourceRunFingerprint",
  // biome-ignore lint/security/noSecrets: field name, not a secret
  "caseIdsSha256",
  "count",
];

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
export function checkReasoning(reasoningDoc, subset) {
  const { run, summary, results } = reasoningDoc ?? {};
  const claimed = run?.options?.difficultSubset;
  assert(claimed, "The reasoning run is not a --difficult-from run.");
  assert(
    claimed.sourceRunFingerprint === subset.provenance.sourceRunFingerprint,
    "The reasoning run does not derive from this System One run.",
  );
  assert(
    SUBSET_FIELDS.every((key) => claimed[key] === subset.provenance[key]),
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
