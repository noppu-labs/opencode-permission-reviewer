import { SESSION_MODEL } from "../kernel/reviewer-config.ts";
import type {
  PANEL_KEYS,
  PanelEdit,
  PanelKey,
  PanelSettings,
} from "../modules/config/models/panel-keys.ts";
import type { PanelRead } from "../modules/config/services/settings-file-io.ts";
import { NO_REVIEWER } from "../modules/status/models/ui-protocol.ts";

/** A read of the config file that did not fail. */
export type StoredPanel = Exclude<PanelRead, { status: "error" }>;

type ChoiceKeys<K extends PanelKey> = (typeof PANEL_KEYS)[K] extends {
  readonly kind: "enum";
  readonly options: readonly (infer O extends PropertyKey)[];
}
  ? O
  : (typeof PANEL_KEYS)[K] extends { readonly kind: "bool" }
    ? "on" | "off"
    : never;

interface RowSpecFor<K extends PanelKey> {
  readonly key: K;
  readonly label: string;
  /** The short text in the menu row. */
  readonly hint?: string;
  /** The full text, shown where the value is changed. */
  readonly detail?: string;
  /** For each option, its description in the choice dialog. */
  readonly choices?: Readonly<Record<ChoiceKeys<K>, string>>;
  /** For a key that may be absent: the entry that removes it. */
  readonly unsetLabel?: string;
  /** Asked about before the removal, when it takes more with it than the key. */
  readonly unsetNote?: string;
}

export type RowSpec = { [K in PanelKey]: RowSpecFor<K> }[PanelKey];

export interface Section {
  readonly id: string;
  readonly title: string;
  readonly rows: readonly RowSpec[];
}

export function choiceDescription(
  spec: RowSpec,
  option: string,
): { description: string } | Record<string, never> {
  const description = Object.entries(spec.choices ?? {}).find(
    ([name]) => name === option,
  )?.[1];
  return typeof description === "string" ? { description } : {};
}

/** A value as the menu shows it. */
export function valueText(
  value: string | number | boolean | undefined,
): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  return value === undefined ? "not set" : String(value);
}

/** Whether the file holds a value for the key, valid or not. */
export function isStored(key: PanelKey, file: StoredPanel): boolean {
  return file.settings[key] !== undefined || file.invalid?.[key] !== undefined;
}

/** Whether the edit's value is in force; one that only stands in for an invalid
 *  stored value is not. */
export function holdsValue(
  file: StoredPanel,
  edit: PanelEdit & { kind: "set" },
): boolean {
  return (
    file.settings[edit.key] === edit.value &&
    file.invalid?.[edit.key] === undefined
  );
}

export function describeMove(
  spec: RowSpec,
  file: StoredPanel,
  edit: PanelEdit,
): string {
  const to = edit.kind === "set" ? valueText(edit.value) : "not set";
  return `${spec.label} would change from ${storedText(spec.key, file)} to ${to}.`;
}

function shownValue(
  key: PanelKey,
  value: string | number | boolean | undefined,
): string {
  if (key === "model" && value === SESSION_MODEL)
    return `${value} (follows your session)`;
  return valueText(value);
}

/** The value `key` has in the file; one the loader ignores is shown as stored. */
function storedText(key: PanelKey, file: StoredPanel): string {
  const invalid = file.invalid?.[key];
  return invalid === undefined
    ? shownValue(key, file.settings[key])
    : `${invalid} (invalid)`;
}

/** While the file's `model` is invalid, no model reviews, whatever the server
 *  has loaded. */
function runningValue(
  key: PanelKey,
  value: string | number | boolean | undefined,
  file: StoredPanel,
): string | number | boolean | undefined {
  return key === "model" && file.invalid?.model !== undefined
    ? NO_REVIEWER.model
    : value;
}

/** `Label  value`. With `· file: value` when the stored value is not the one
 *  the server is running; when the server did not answer the file's value is
 *  shown and marked, since what is running is not known. */
export function rowTitle(
  spec: RowSpec,
  running: PanelSettings | undefined,
  file: StoredPanel,
): string {
  const stored = storedText(spec.key, file);
  if (running === undefined) {
    return `${spec.label}  ${stored} · running value unknown`;
  }
  const raw = running[spec.key];
  const now = shownValue(spec.key, runningValue(spec.key, raw, file));
  const same =
    raw === file.settings[spec.key] && file.invalid?.[spec.key] === undefined;
  const marker = same ? "" : ` · file: ${stored}`;
  return `${spec.label}  ${now}${marker}`;
}
