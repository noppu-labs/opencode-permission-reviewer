import { expandHome } from "../../../utils/expand-home.ts";
import {
  type KeySpec,
  PANEL_KEYS,
  type PanelEdit,
  type PanelKey,
  type PanelSettings,
} from "../models/panel-keys.ts";

/** One sentence on what stops happening, shown before a change that removes a
 *  safeguard. Separate from the brake copy in the UI. */
const LOOSENING_COPY: Readonly<Partial<Record<PanelKey, string>>> = {
  enforcementMode:
    "Observe mode audits policy decisions but never enforces policy rules or actor gates.",
  escalationMode:
    "Escalations will wait for you instead of being denied, so an unattended session can stall on a prompt.",
  systemOneEscalation:
    "System One escalations will go to the escalation reviewer first, which can allow them instead of asking you.",
  reasoningReviewerAllowStrictness:
    "More of the reasoning reviewer's allows will then stand although it rated its evidence partial, instead of coming to you. With permissive, you need not have clearly asked for the action.",
  systemOneDenialReview:
    "Uncertain System One denials will be sent to the escalation reviewer, which can allow them.",
  protectedConfigEscalation:
    "Requests that could change the reviewer's own config will go to the reviewer model instead of to you. A change there can switch protections off.",
  audit: "Review decisions will no longer be recorded in the audit file.",
  confidenceThreshold:
    "A lower threshold lets the reviewer's allow or deny stand with less confidence, so fewer decisions come to you.",
  systemOneConfidenceThreshold:
    "A lower floor lets System One decisions stand with less confidence, so fewer escalate to you.",
  systemOneReasoningThreshold:
    "A lower threshold sends more System One escalations to the reasoning reviewer, which can allow them, instead of to you.",
  systemOneSupportingConfidenceThreshold:
    "A lower threshold lets System One allow when its weakest supporting classification is less certain.",
  systemOneScopeAlignmentThreshold:
    "A lower threshold lets System One allow when the intent-scope signal (withinIntentScope) is weaker.",
  systemOneIncompleteEvidenceConfidenceThreshold:
    "A lower threshold lets System One allow with less outcome confidence when it rates the evidence incomplete.",
};

function loosens(spec: KeySpec, from: unknown, to: unknown): boolean {
  switch (spec.kind) {
    case "enum":
      return (spec.loosen ?? []).some(([a, b]) => a === from && b === to);
    case "bool":
      return (
        (spec.loosen === "on-to-off" && from === true && to === false) ||
        (spec.loosen === "off-to-on" && from === false && to === true)
      );
    case "int":
    case "number":
      return (
        spec.loosen === "lower" &&
        typeof from === "number" &&
        typeof to === "number" &&
        to < from
      );
    case "text":
      return false;
  }
}

/** The confirmation copy when `edit` loosens the value stored in the file
 *  (not the value the server is running), else undefined. */
export function looseningOf(
  edit: PanelEdit,
  file: PanelSettings,
): string | undefined {
  if (edit.kind !== "set") return undefined;
  return loosens(PANEL_KEYS[edit.key], file[edit.key], edit.value)
    ? LOOSENING_COPY[edit.key]
    : undefined;
}

/** What an edit to `auditPath` changes, asked about on every set or removal
 *  that changes the file: the records move, and the file they were going to stops receiving them. */
function auditPathCopy(
  edit: PanelEdit,
  file: PanelSettings,
): string | undefined {
  if (edit.key !== "auditPath") return undefined;
  if (edit.kind === "unset" && file.auditPath === undefined) return undefined;
  const to =
    edit.kind === "set" ? expandHome(edit.value) : "the default location";
  if (file.auditPath !== undefined && expandHome(file.auditPath) === to) {
    return undefined;
  }
  return `Audit records will go to ${to}; the current file stops receiving them.`;
}

/** The sentence to confirm before saving `edit`: a loosening, or a move of
 *  the audit file. */
export function confirmationOf(
  edit: PanelEdit,
  file: PanelSettings,
): string | undefined {
  return looseningOf(edit, file) ?? auditPathCopy(edit, file);
}
