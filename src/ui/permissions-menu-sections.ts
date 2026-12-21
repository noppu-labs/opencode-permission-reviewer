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
] as const satisfies readonly Section[];

export type SectionId = (typeof SECTIONS)[number]["id"];

/** A value as the menu shows it. */
export function valueText(
  value: string | number | boolean | undefined,
): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  return value === undefined ? "not set" : String(value);
}

/** `Label  value`. With `· file: value` when the stored value is not the one
 *  the server is running; when the server did not answer the file's value is
 *  shown and marked, since what is running is not known. */
export function rowTitle(
  spec: RowSpec,
  running: PanelSettings | undefined,
  file: PanelSettings,
): string {
  const stored = file[spec.key];
  if (running === undefined) {
    return `${spec.label}  ${valueText(stored)} · running value unknown`;
  }
  const now = running[spec.key];
  const marker = now === stored ? "" : ` · file: ${valueText(stored)}`;
  return `${spec.label}  ${valueText(now)}${marker}`;
}
