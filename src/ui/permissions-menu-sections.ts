import type {
  PanelKey,
  PanelSettings,
} from "../modules/config/models/panel-keys.ts";

export interface RowSpec {
  readonly key: PanelKey;
  readonly label: string;
  readonly hint?: string;
}

export interface Section {
  readonly id: string;
  readonly title: string;
  readonly rows: readonly RowSpec[];
}

export const SECTIONS: readonly Section[] = [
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
];

/** A value as the menu shows it. */
export function valueText(
  value: string | number | boolean | undefined,
): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  return value === undefined ? "not set" : String(value);
}

/** `Label  value`, with `· file: value` when the stored value is not the one
 *  the server is running. */
export function rowTitle(
  spec: RowSpec,
  running: PanelSettings,
  file: PanelSettings,
): string {
  const now = running[spec.key];
  const stored = file[spec.key];
  const marker = now === stored ? "" : ` · file: ${valueText(stored)}`;
  return `${spec.label}  ${valueText(now)}${marker}`;
}
