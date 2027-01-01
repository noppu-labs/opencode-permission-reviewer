import { expandHome } from "../../../utils/expand-home.ts";
import {
  type KeySpec,
  PANEL_KEYS,
  type PanelEdit,
  type PanelKey,
  type PanelSettings,
} from "../models/panel-keys.ts";
import type { PanelRead } from "./settings-file-io.ts";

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
  sessionSteeringStrictness:
    "The reviewer will then decide more requests that change or write to a session, or set up or start an automation, instead of you. With permissive, you need not have clearly asked for them.",
  otherPluginAskStrictness:
    "The reviewer will then decide more questions on which another plugin left a message, instead of you. With permissive, you need not have clearly asked for the action.",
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

/** For an invalid stored value: looser than the resolved value or the running
 *  one, or when the server did not answer, not the strictest choice. */
function loosensInvalid(
  edit: PanelEdit & { kind: "set" },
  file: PanelSettings,
  running: PanelSettings | undefined,
): boolean {
  const spec = PANEL_KEYS[edit.key];
  if (loosens(spec, file[edit.key], edit.value)) return true;
  if (running !== undefined)
    return loosens(spec, running[edit.key], edit.value);
  return (
    spec.kind === "enum" &&
    spec.options.some((option) => loosens(spec, option, edit.value))
  );
}

/** The confirmation copy when `edit` loosens the value stored in the file
 *  (not the value the server is running), else undefined. An invalid stored
 *  value also compares with the running value, or with every stricter choice
 *  when the server did not answer. */
export function looseningOf(
  edit: PanelEdit,
  file: PanelSettings,
  invalid = false,
  running?: PanelSettings,
): string | undefined {
  if (edit.kind !== "set") return undefined;
  const loosensValue = invalid
    ? loosensInvalid(edit, file, running)
    : loosens(PANEL_KEYS[edit.key], file[edit.key], edit.value);
  return loosensValue ? LOOSENING_COPY[edit.key] : undefined;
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
  invalid = false,
  running?: PanelSettings,
): string | undefined {
  return looseningOf(edit, file, invalid, running) ?? auditPathCopy(edit, file);
}

/** The confirmation before saving `edit` against a fresh read of the file,
 *  with the running settings when the server answered. */
export function confirmationForFile(
  edit: PanelEdit,
  file: Exclude<PanelRead, { status: "error" }>,
  running?: PanelSettings,
): string | undefined {
  return confirmationOf(
    edit,
    file.settings,
    file.invalid?.[edit.key] !== undefined,
    running,
  );
}
