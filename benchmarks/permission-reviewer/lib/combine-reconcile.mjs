import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { caseDigest, loadDataset, modelInput } from "./dataset.mjs";
import { openPlugin } from "./plugin.mjs";
import { assert } from "./util.mjs";

const DEFAULT_DATA = fileURLToPath(
  new URL("../data/cases.jsonl", import.meta.url),
);

/** The plugin's default routing (systemOneEscalation "standard", systemOneDenialReview false) with an escalationReviewer set. */
export const STANDARD_ROUTING = Object.freeze({
  reasoningFirst: false,
  denialReview: false,
});
/** The plugin's default reasoning reviewer allow strictness (reasoningReviewerAllowStrictness "balanced"). */
export const DEFAULT_ALLOW_STRICTNESS = "balanced";

const handoffTrigger = (systemOneRow) =>
  systemOneRow.decision?.outcome === "escalate"
    ? "jev-escalate"
    : "jev-uncertain-allow";
const jevOutcome = (systemOneRow) =>
  systemOneRow.status === "valid"
    ? { kind: "valid", parsed: { decision: systemOneRow.decision } }
    : { kind: "invalid" };

/** The reasoning reviewer's result as the plugin's System One backend returns it after a hand-off, then through the core's post-review gates. */
export function reasoningReconciler(
  adapter,
  cases,
  { allowStrictness = DEFAULT_ALLOW_STRICTNESS } = {},
) {
  async function reviewedAgain(row, gated, model) {
    const c = cases.get(row.caseId);
    assert(c, `Case ${row.caseId} is not in the corpus.`);
    assert(
      caseDigest(c) === row.caseHash,
      `Case ${row.caseId} differs from the corpus.`,
    );
    const prepared = await adapter.prepare(modelInput(c), model);
    return adapter.reevaluate(prepared, gated);
  }
  return async function reconcile(systemOneRow, reasoningRow, models) {
    const trigger = handoffTrigger(systemOneRow);
    const handoff = {
      model: models.reasoning.model,
      jevCritical: adapter.jevCriticalHolds(
        jevOutcome(systemOneRow),
        trigger,
        STANDARD_ROUTING,
      ),
      allowStrictness,
      escalatedFrom: {
        model: models.systemOne.model,
        reason: systemOneRow.gated?.reason ?? "",
        trigger,
      },
    };
    const gated = adapter.reasoningResult(
      structuredClone(reasoningRow.gated),
      handoff,
      systemOneRow.decision?.risk_level,
      systemOneRow.systemOneSignals,
    );
    const effective =
      gated.kind === reasoningRow.gated.kind
        ? reasoningRow.effective
        : await reviewedAgain(reasoningRow, gated, models.reasoning);
    return { gated, effective };
  };
}
/** The reconciler for the CLI: the plugin checkout at --repo, which must be the source both runs used, and the corpus they ran on. */
export async function pluginReconciler(a, systemOneRun) {
  assert(a.repo, "Specify --repo with the plugin checkout the runs used.");
  const adapter = await openPlugin(a.repo, {
    allowDrift: !!a["allow-drift"],
  });
  assert(
    adapter.snapshot.sourceSha256 === systemOneRun?.source?.sourceSha256,
    "The plugin checkout differs from the source the runs used.",
  );
  const data = await loadDataset(resolve(a.data ?? DEFAULT_DATA));
  assert(
    data.hash === systemOneRun.datasetHash,
    "The corpus differs from the one the runs used.",
  );
  return reasoningReconciler(
    adapter,
    new Map(data.cases.map((c) => [c.id, c])),
  );
}
