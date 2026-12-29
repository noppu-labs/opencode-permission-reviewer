// Reviewer prompt section renderers: action purpose, ask decisions, policy summary and the actor-context sections.

import type {
  ActionPurpose,
  AskDecision,
} from "../../../kernel/actor-context-types.ts";
import type {
  PolicyTrace,
  ReviewerConfig,
} from "../../../kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../models/review-envelope.ts";
import {
  renderActor,
  renderCompleteness,
  renderIntentBlocks,
  renderLineage,
} from "./actor-sections.ts";
import { DISMISSED_ANSWER } from "./ask-decisions.ts";
import { UNANSWERED } from "./ask-events.ts";
import { renderCapability } from "./capability-section.ts";
import { stableJson } from "./prompt-budget.ts";

export function renderActionPurpose(
  purpose: ActionPurpose | undefined,
  max: number,
  intentReference = false,
): string {
  if (purpose === undefined) {
    return `ACTION_PURPOSE\n${stableJson({ source: "unavailable", confidence: "unknown" }, max)}`;
  }
  return `ACTION_PURPOSE\n${stableJson(
    {
      source: purpose.source,
      confidence: purpose.confidence,
      ...(purpose.text === undefined
        ? {}
        : {
            text:
              intentReference && purpose.source === "intent-derived"
                ? "<see literal intent sections>"
                : purpose.text,
          }),
    },
    max,
  )}`;
}

/** Rendering budget for USER_ASK_DECISIONS. */
export const ASK_DECISIONS_CHARS = 3_000;

/** Compact rendering of ask decisions, one line per question (full UTC
 *  timestamp, quoted question, answer). The date keeps answers apart in
 *  sessions that span several days. `undefined` when there is nothing to show
 *  so the whole section is omitted rather than padded with a placeholder. */
export function renderAskDecisions(
  decisions: AskDecision[] | undefined,
): string | undefined {
  if (decisions === undefined || decisions.length === 0) return;
  const lines = decisions.map((decision) => {
    const time = new Date(decision.at).toISOString().replace(/\.\d{3}Z$/, "Z");
    const answer =
      decision.answer === UNANSWERED || decision.answer === DISMISSED_ANSWER
        ? decision.answer
        : JSON.stringify(decision.answer);
    return `[${time}] Q: ${JSON.stringify(decision.question)} A: ${answer}`;
  });
  // A captured line is at most about 1,850 characters: quoting can double a
  // 600-character question and a 300-character answer.
  let omitted = 0;
  let text = lines.join("\n");
  while (text.length > ASK_DECISIONS_CHARS && omitted < lines.length - 1) {
    omitted++;
    text = [
      `<omitted older answers="${omitted}" />`,
      ...lines.slice(omitted),
    ].join("\n");
  }
  return text;
}

// --- policy summary section -------------------------------------------------

export function renderPolicySummary(
  trace: PolicyTrace | undefined,
  max: number,
): string {
  if (trace === undefined)
    return "EFFECTIVE_POLICY_SUMMARY\n<no policy evaluation available />";
  return `EFFECTIVE_POLICY_SUMMARY\n${stableJson(
    {
      hash: trace.effectivePolicyHash,
      route: trace.finalRoute,
      mode: trace.mode,
      matches: trace.matchedRules.map((m) => ({
        id: m.id,
        effect: m.effect,
        reason: m.reason,
      })),
    },
    max,
  )}`;
}

// --- actor/lineage/intent prompt sections -----------------------------------

/** Render the actor-context prompt sections, or a single placeholder when
 *  resolution produced nothing (keeps the prompt compact for unknown actors). */
export function actorEvidenceSections(
  envelope: ReviewEnvelope,
  config: ReviewerConfig,
): string[] {
  const actor = envelope.actor;
  const lineage = envelope.lineage;
  const intent = envelope.intent;
  const completeness = envelope.evidenceCompleteness;
  if (actor === undefined || lineage === undefined || intent === undefined) {
    return ["ACTOR_CONTEXT\n<unavailable />"];
  }
  const cap = config.maxPartChars * 2;
  const sections = [
    `ACTOR_CONTEXT\n${renderActor(actor, cap)}`,
    `SESSION_LINEAGE\n${renderLineage(lineage, cap)}`,
    `DIRECT_USER_INTENT\n${renderIntentBlocks(intent.directUserIntent, config.maxIntentChars, config.intentMessages)}`,
    `DELEGATED_TASK\n${renderIntentBlocks(intent.delegatedTask, cap)}`,
    `LOCAL_SESSION_CONTEXT\n${lineage.origin === "human-root" ? "<see DIRECT_USER_INTENT />" : renderIntentBlocks(intent.localSessionIntent, cap, config.intentMessages)}`,
  ];
  if (envelope.capability !== undefined) {
    sections.push(
      `CAPABILITY_ASSESSMENT\n${renderCapability(envelope.capability, cap)}`,
    );
  }
  if (completeness !== undefined) {
    sections.push(
      `EVIDENCE_COMPLETENESS\n${renderCompleteness(completeness, cap)}`,
    );
  }
  return sections;
}
