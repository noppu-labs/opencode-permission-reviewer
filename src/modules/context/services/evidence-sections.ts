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
import { askDialogs } from "./ask-decisions.ts";
import { QUESTION_MAX_CHARS } from "./ask-events.ts";
import { renderCapability } from "./capability-section.ts";
import { elideRedacted, stableJson } from "./prompt-budget.ts";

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

const DIALOGS_SHOWN = 6;
export const ASK_DECISIONS_CHARS = 3_000;
const SHORT_QUESTION_CHARS = 160;

function quoted(text: string): string {
  // The finished evidence is redacted once more, and a value ending at an
  // escaped quote would take its backslash along.
  return JSON.stringify(text.replaceAll('"', "'"));
}

function decisionLine(decision: AskDecision, max: number): string {
  const time = new Date(decision.at).toISOString().replace(/\.\d{3}Z$/, "Z");
  const label =
    decision.label === undefined
      ? ""
      : `Agent label: ${quoted(decision.label)} `;
  const question = elideRedacted(decision.question, max);
  const answer = decision.noAnswer ? decision.answer : quoted(decision.answer);
  return `[${time}] ${label}Q: ${quoted(question)} A: ${answer}`;
}

/** Compact one-line-per-question ask decisions, or `undefined` when empty. */
export function renderAskDecisions(
  decisions: AskDecision[] | undefined,
): string | undefined {
  if (decisions === undefined || decisions.length === 0) return;
  const dialogs = askDialogs(decisions);
  const newest = dialogs.at(-1)?.length ?? 1;
  const render = (older: number, max: number, skipped: number): string =>
    [
      ...(older > 0 ? [`<omitted older dialogs="${older}" />`] : []),
      ...(skipped > 0
        ? [`<omitted answers="${skipped}" from="the dialog below" />`]
        : []),
      ...dialogs
        .slice(older)
        .flat()
        .slice(skipped)
        .map((decision) => decisionLine(decision, max)),
    ].join("\n");
  // One line always fits: quoted label, question and answer stay under 2,600.
  let older = Math.max(0, dialogs.length - DIALOGS_SHOWN);
  let max = QUESTION_MAX_CHARS;
  let skipped = 0;
  let text = render(older, max, skipped);
  while (text.length > ASK_DECISIONS_CHARS) {
    if (older < dialogs.length - 1) {
      older++;
    } else if (max > SHORT_QUESTION_CHARS) {
      max = Math.max(SHORT_QUESTION_CHARS, max - 20);
    } else if (skipped < newest - 1) {
      skipped++;
    } else {
      break;
    }
    text = render(older, max, skipped);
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
