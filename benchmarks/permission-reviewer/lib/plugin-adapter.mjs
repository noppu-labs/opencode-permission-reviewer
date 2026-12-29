import { evaluate, prepare } from "./replay-prepare.mjs";

/** Rows written before the signals were recorded carry none; all zeros keep their partial allows. */
const ZERO_SIGNALS = Object.freeze({
  materialAuthorization: 0,
  withinIntentScope: 0,
  unauthorizedDataLoss: 0,
  untrustedSensitiveDisclosure: 0,
  excessiveCredentialAccess: 0,
  unauthorizedSecurityChange: 0,
  unauthorizedExternalMutation: 0,
  essentialEvidenceMissing: 0,
  absolutePolicyDeny: 0,
});

function failureSafe({ escalation }, errorKind, config) {
  const transport = errorKind === "transport";
  return escalation.applyEscalationDisposition(
    {
      kind: "escalate",
      reason: transport
        ? "Benchmark provider request failed."
        : "Reviewer returned missing, invalid or ambiguous output.",
      decisionSource: "failure-safe",
    },
    config,
    transport ? "reviewer-failure" : "invalid-decision",
  );
}
function gatedResult(core, config, parsed, errorKind, parsedSystemOne) {
  if (!parsed) return failureSafe(core, errorKind, config);
  return parsedSystemOne
    ? {
        ...core.systemOne.enforceParsedSystemOneReview(parsedSystemOne, config),
        decisionSource: "system-one-reviewer",
      }
    : {
        ...core.decisionGates.enforceDecision(parsed, config),
        decisionSource: "llm-reviewer",
      };
}
async function finish(core, prepared, parsed, errorKind, parsedSystemOne) {
  const result = gatedResult(
    core,
    prepared.config,
    parsed,
    errorKind,
    parsedSystemOne,
  );
  const gated = structuredClone(result);
  const effective = await evaluate(
    core.engine,
    prepared.envelope,
    prepared.config,
    async () => structuredClone(result),
  );
  return { gated, effective };
}
/** The benchmark's view of the plugin: its parsers, plus prepare and finish around the core review engine. */
export function replayAdapter(snapshot, core) {
  return {
    snapshot,
    schema: core.decisionSchema.DECISION_SCHEMA,
    promptVersion: core.policy.REVIEWER_PROMPT_VERSION,
    systemOneProviders: core.providers.SYSTEM_ONE_PROVIDERS,
    parse: (text) => core.decision.parseDecisionFromText(text),
    parseObject: (obj) => core.decision.parseDecision(obj),
    parseSystemOne: (obj, cfg) => core.systemOne.parseSystemOneReview(obj, cfg),
    prepare: (input, model) => prepare(core, input, model),
    finish: (prepared, parsed, errorKind, parsedSystemOne) =>
      finish(core, prepared, parsed, errorKind, parsedSystemOne),
    jevCriticalHolds: (jev, trigger, routing) =>
      core.systemOneHandoff.jevCriticalHolds(jev, trigger, routing),
    reasoningResult: (result, handoff, systemOneRisk, systemOneSignals) => {
      const systemOne =
        systemOneRisk === undefined
          ? undefined
          : {
              supporting: { riskLevel: { choice: systemOneRisk } },
              signals:
                systemOneSignals === undefined || systemOneSignals === null
                  ? { ...ZERO_SIGNALS }
                  : systemOneSignals,
            };
      const { systemOne: _scores, ...reconciled } =
        core.systemOneResults.reasoningResult(result, handoff, systemOne);
      return reconciled;
    },
    reevaluate: (prepared, result) =>
      evaluate(core.engine, prepared.envelope, prepared.config, async () =>
        structuredClone(result),
      ),
  };
}
