import { PANEL_KEYS } from "../modules/config/models/panel-keys.ts";
import type { Section } from "./permissions-menu-sections.ts";

// biome-ignore lint/nursery/useExplicitType: `as const satisfies` keeps the literal ids that SectionId derives from
export const SECTIONS = [
  {
    id: "safety",
    title: "Safety modes",
    rows: [
      {
        key: "enforcementMode",
        label: "Enforcement mode",
        hint: "enforce applies policy rules; observe only audits",
        choices: {
          observe: "only audits policy rules and actor gates",
          enforce: "applies policy rules and actor gates",
        },
      },
      {
        key: "escalationMode",
        label: "Escalation mode",
        hint: "manual waits for you; deny refuses",
        choices: {
          manual: "an escalation waits for you",
          deny: "an escalation is refused",
        },
      },
      {
        key: "sessionSteeringStrictness",
        label: "Session changes",
        hint: "when an agent changes a session or automation",
        choices: {
          strict: "you decide, no review",
          balanced: "approved if you clearly asked for it",
          permissive: "reviewed like any other request",
        },
      },
      {
        key: "otherPluginAskStrictness",
        label: "Other plugins' questions",
        hint: "when another plugin left a message",
        choices: {
          strict: "you decide; the reviewer can only deny",
          balanced: "approved if you clearly asked for it",
          permissive: "reviewed like any other request",
        },
      },
    ],
  },
  {
    id: "reviewer",
    title: "Reviewer",
    rows: [
      {
        key: "model",
        label: "Reviewer model",
        hint: "provider/model, or session",
        detail:
          "provider/model that reviews each permission request, or session for the model of the main session",
      },
      {
        key: "variant",
        label: "Reasoning variant",
        hint: "the reviewer model's variant",
        detail:
          "the reviewer model's variant, such as medium; with session, a variant is used only when the model has it",
      },
      {
        key: "escalationReviewerModel",
        label: "Escalation reviewer model",
        hint: "optional, for hand-offs",
        detail:
          "optional provider/model for System One hand-offs; not a System One model",
        unsetLabel: "Remove the escalation reviewer",
        unsetNote:
          "This removes the whole escalationReviewer entry from the file, including its variant and timeout.",
      },
      {
        key: "systemOneEscalation",
        label: "System One escalation",
        hint: "where its escalations go first",
        choices: {
          standard: "only unsure or failed reviews",
          "reasoning-first": "all go to the reasoning reviewer",
        },
      },
      {
        key: "systemOneDenialReview",
        label: "System One denial review",
        hint: "reasoning checks uncertain denials",
        choices: {
          on: "uncertain denials go to the reasoning reviewer",
          off: "its denials are final",
        },
      },
      {
        key: "reasoningReviewerAllowStrictness",
        label: "Reasoning reviewer allow strictness",
        hint: "when its allow counts",
        choices: {
          strict: "only with complete evidence",
          balanced: "gaps OK if System One agrees, you asked",
          permissive: "evidence gaps OK if System One agrees",
        },
      },
    ],
  },
  {
    id: "thresholds",
    title: "Thresholds",
    rows: [
      {
        key: "confidenceThreshold",
        label: "Confidence threshold",
        hint: "below it, a decision escalates",
        detail:
          "minimum confidence to act on a decision; below it escalates (0.5 to 1)",
      },
      {
        key: "systemOneConfidenceThreshold",
        label: "System One confidence",
        hint: "below it, its decision escalates",
        detail:
          "calibrated outcome-confidence floor for System One; below it escalates (0.3 to 1)",
      },
      {
        key: "systemOneReasoningThreshold",
        label: "System One reasoning",
        hint: "allow or deny odds needed to hand off",
        detail:
          "combined allow/deny probability that hands an explicit escalation to reasoning (0 to 1); with a setting of 0.38 or lower, an ask that leans towards allow can go there too",
      },
      {
        key: "systemOneSupportingConfidenceThreshold",
        label: "System One supporting confidence",
        hint: "lowest support for an allow",
        detail:
          "weakest supporting-classification confidence below which System One cannot auto-allow (0 to 1)",
      },
      {
        key: "systemOneScopeAlignmentThreshold",
        label: "System One intent scope",
        hint: "lowest scope signal for an allow",
        detail:
          "intent-scope signal (withinIntentScope) below which System One cannot auto-allow (0 to 1)",
      },
      {
        key: "systemOneIncompleteEvidenceConfidenceThreshold",
        label: "System One incomplete evidence",
        hint: "confidence to allow despite gaps",
        detail:
          "outcome confidence System One needs to auto-allow when it rates the evidence incomplete (0 to 1)",
      },
    ],
  },
  {
    id: "timing",
    title: "Timing",
    rows: [
      {
        key: "timeoutMs",
        label: "Review timeout",
        hint: "ms for one reviewer call; the agent waits",
        detail: `how long one reviewer call may take, in ms (${PANEL_KEYS.timeoutMs.min} to ${PANEL_KEYS.timeoutMs.max}); a longer wait holds the agent`,
      },
      {
        key: "reviewBudgetMs",
        label: "Review budget",
        hint: "optional, ms for a whole review with hand-offs",
        detail: `optional total deadline for a review including hand-offs, in ms (${PANEL_KEYS.reviewBudgetMs.min} to ${PANEL_KEYS.reviewBudgetMs.max})`,
      },
    ],
  },
  {
    id: "audit",
    title: "Audit and debug",
    rows: [
      {
        key: "audit",
        label: "Audit",
        hint: "record every decision in the audit file",
        choices: {
          on: "record every review decision",
          off: "keep no record",
        },
      },
      {
        key: "auditPath",
        label: "Audit file",
        hint: "optional, default location if not set",
        detail:
          "optional path for the audit file; the default location is used when it is not set",
        unsetLabel: "Use the default location",
      },
      {
        key: "askDecisions",
        label: "Ask decisions",
        hint: "show the reviewer your answers to agent questions",
        choices: {
          on: "the reviewer sees your answers as evidence",
          off: "it does not see them",
        },
      },
      {
        key: "retainReviewSessions",
        label: "Keep review sessions",
        hint: "keep the reviewer's sessions, for debugging",
        choices: {
          on: "keep the reviewer's sessions after a review",
          off: "delete them after a review",
        },
      },
      {
        key: "debug",
        label: "Debug logging",
        hint: "verbose logs on stderr",
        choices: {
          on: "verbose logs on the OpenCode process's stderr",
          off: "no verbose logs",
        },
      },
    ],
  },
  {
    id: "providers",
    title: "Providers",
    // Edited by `openProviders`, which is not a list of panel keys.
    rows: [],
  },
] as const satisfies readonly Section[];

export type SectionId = (typeof SECTIONS)[number]["id"];
