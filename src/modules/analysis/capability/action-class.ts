// Action class claims made by the classifiers, and resolution for a command none claimed: the most specific observed surface wins, first match in a fixed order.

import type { CapabilityActionClass } from "../../../kernel/reviewer-config.ts";
import type { CapabilityFacts, ClassConfidence } from "./capability-facts.ts";

type ResolvedClass = readonly [CapabilityActionClass, ClassConfidence];

/** Pick the class when no classifier claimed one, preferring the most
 *  specific observed surface. */
export function resolveActionClass(facts: CapabilityFacts): void {
  if (facts.dominantClass !== "unknown") return;
  const [actionClass, confidence] =
    effectClass(facts) ?? writeOrReadClass(facts);
  facts.dominantClass = actionClass;
  facts.classConfidence = confidence;
}

function effectClass(facts: CapabilityFacts): ResolvedClass | undefined {
  if (facts.deletion) return ["destruction", "high"];
  if (facts.gitMutation) return ["git-mutation", "high"];
  if (facts.externalWrite) return ["external-write", "high"];
  const outranking = outrankingNewForm(facts);
  if (outranking !== undefined) return outranking;
  if (facts.createsAdHocCode || facts.executesCode)
    return ["code-execution", facts.createsAdHocCode ? "high" : "medium"];
  if (facts.invokesPackageLifecycle) return ["package-management", "high"];
  if (facts.persistence) return ["persistence", "high"];
  return undefined;
}

/** A command whose only code execution is a program path, a runner, `eval` or
 *  a versioned name keeps its persistence or privilege-escalation class. */
function outrankingNewForm(facts: CapabilityFacts): ResolvedClass | undefined {
  if (!facts.newFormExecution || facts.establishedExecution) return undefined;
  if (facts.persistence) return ["persistence", "high"];
  if (facts.privilegeEscalation) return ["privilege-escalation", "high"];
  return undefined;
}

function writeOrReadClass(facts: CapabilityFacts): ResolvedClass {
  if (facts.privilegeEscalation) return ["privilege-escalation", "high"];
  if (facts.workspaceWrite) return ["workspace-write", "medium"];
  if (facts.temporaryWrite) return ["temporary-write", "high"];
  // An unrecognized executable is present: report unknown rather than
  // read-only. Absence of detected effects is not evidence of absence.
  if (facts.sawUnknownExecutable) return ["unknown", "low"];
  if (facts.sawReadOnlyExecutable || (facts.gitObserved && !facts.gitMutation))
    return ["read-only", "medium"];
  return ["unknown", "low"];
}

/** Set the action class with high confidence, replacing any earlier one. */
export function claimClass(
  facts: CapabilityFacts,
  actionClass: CapabilityActionClass,
): void {
  facts.dominantClass = actionClass;
  facts.classConfidence = "high";
}

/** Set the action class with high confidence unless one is already set. */
export function claimUnsetClass(
  facts: CapabilityFacts,
  actionClass: CapabilityActionClass,
): void {
  if (facts.dominantClass === "unknown") claimClass(facts, actionClass);
}
