import {
  type KeySpec,
  PANEL_KEYS,
  type PanelEdit,
  type PanelKey,
  type PanelSettings,
} from "../models/panel-keys.ts";

/** One sentence on what stops happening, shown before a change that removes a
 *  safeguard. Separate from the brake copy in the UI. */
const LOOSENING_COPY: Readonly<Record<PanelKey, string>> = {
  enforcementMode:
    "Observe mode audits policy decisions but never enforces policy rules or actor gates.",
  escalationMode:
    "Escalations will wait for you instead of being denied, so an unattended session can stall on a prompt.",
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
