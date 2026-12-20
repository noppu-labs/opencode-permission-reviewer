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
        hint: "enforce applies policy rules and actor gates; observe only audits them",
      },
      {
        key: "escalationMode",
        label: "Escalation mode",
        hint: "manual waits for you on an escalation; deny refuses it",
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
        hint: "provider/model that reviews each permission request",
      },
      {
        key: "variant",
        label: "Reasoning variant",
        hint: "the reviewer model's variant, such as medium",
      },
      {
        key: "escalationReviewerModel",
        label: "Escalation reviewer model",
        hint: "optional provider/model for System One hand-offs; not a System One model",
        unsetLabel: "Remove the escalation reviewer",
        unsetNote:
          "This removes the whole escalationReviewer entry from the file, including its variant and timeout.",
      },
      {
        key: "systemOneEscalation",
        label: "System One escalation",
        hint: "reasoning-first hands every escalation to the escalation reviewer first",
      },
      {
        key: "systemOneDenialReview",
        label: "System One denial review",
        hint: "send uncertain System One denials to the escalation reviewer",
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
        hint: "minimum confidence to act on a decision; below it escalates (0.5 to 1)",
      },
      {
        key: "systemOneConfidenceThreshold",
        label: "System One confidence",
        hint: "calibrated outcome-confidence floor for System One; below it escalates (0.3 to 1)",
      },
      {
        key: "systemOneReasoningThreshold",
        label: "System One reasoning",
        hint: "combined allow/deny probability needed to hand an explicit escalation to reasoning (0 to 1)",
      },
      {
        key: "systemOneSupportingConfidenceThreshold",
        label: "System One supporting confidence",
        hint: "weakest supporting-classification confidence below which System One cannot auto-allow (0 to 1)",
      },
      {
        key: "systemOneScopeAlignmentThreshold",
        label: "System One intent scope",
        hint: "intent-scope signal (withinIntentScope) below which System One cannot auto-allow (0 to 1)",
      },
      {
        key: "systemOneIncompleteEvidenceConfidenceThreshold",
        label: "System One incomplete evidence",
        hint: "outcome confidence System One needs to auto-allow when it rates the evidence incomplete (0 to 1)",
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
        hint: `how long one reviewer call may take, in ms (${PANEL_KEYS.timeoutMs.min} to ${PANEL_KEYS.timeoutMs.max}); a longer wait holds the agent`,
      },
      {
        key: "reviewBudgetMs",
        label: "Review budget",
        hint: `optional total deadline for a review including hand-offs, in ms (${PANEL_KEYS.reviewBudgetMs.min} to ${PANEL_KEYS.reviewBudgetMs.max})`,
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
        hint: "record every review decision in the audit file",
      },
      {
        key: "auditPath",
        label: "Audit file",
        hint: "optional path for the audit file; the default location is used when it is not set",
        unsetLabel: "Use the default location",
      },
      {
        key: "askDecisions",
        label: "Ask decisions",
        hint: "show the reviewer what you answered in agent ask dialogs, as evidence of what you authorized",
      },
      {
        key: "retainReviewSessions",
        label: "Keep review sessions",
        hint: "keep the reviewer's child sessions after a review (for debugging)",
      },
      {
        key: "debug",
        label: "Debug logging",
        hint: "verbose logs on the OpenCode process's stderr",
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
