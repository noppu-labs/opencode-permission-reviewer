import type {
  PanelKey,
  PanelSettings,
} from "../modules/config/models/panel-keys.ts";

export interface RowSpec {
  readonly key: PanelKey;
  readonly label: string;
  readonly hint?: string;
  /** For a key that may be absent: the entry that removes it. */
  readonly unsetLabel?: string;
  /** Asked about before the removal, when it takes more with it than the key. */
  readonly unsetNote?: string;
}

export interface Section {
  readonly id: string;
  readonly title: string;
  readonly rows: readonly RowSpec[];
}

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
