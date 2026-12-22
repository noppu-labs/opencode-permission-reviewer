import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { isRecord } from "../../../utils/is-record.ts";
import {
  type KeySpec,
  type NonEmptyPath,
  PANEL_KEYS,
  type PanelChoice,
  type PanelEdit,
  type PanelKey,
  type PanelSettings,
  type PanelValueOf,
} from "../models/panel-keys.ts";
import { resolveSystemOneProvider } from "../models/system-one-provider-config.ts";
import { resolveConfig } from "./config.ts";
import { filePathProblem, valueProblem } from "./panel-values.ts";
import { isSystemOneReviewerModel } from "./reviewer-model.ts";

const KEYS = Object.keys(PANEL_KEYS) as PanelKey[];

function specOf(key: PanelKey): KeySpec {
  return PANEL_KEYS[key];
}

function isPanelKey(key: string): key is PanelKey {
  return Object.hasOwn(PANEL_KEYS, key);
}

/** The value at `path` below `root`, undefined when any step is missing. */
export function valueAt(root: unknown, path: readonly string[]): unknown {
  let node = root;
  for (const step of path) {
    if (!isRecord(node)) return undefined;
    node = node[step];
  }
  return node;
}

function isNonEmpty(path: readonly string[]): path is NonEmptyPath {
  return path.length > 0;
}

function nest(path: NonEmptyPath, value: unknown): Record<string, unknown> {
  const [head, ...rest] = path;
  return { [head]: isNonEmpty(rest) ? nest(rest, value) : value };
}

function isPanelValueOf<K extends PanelKey>(
  key: K,
  value: unknown,
): value is PanelValueOf<K> {
  return valueProblem(key, specOf(key), value) === undefined;
}

type Draft = { -readonly [K in PanelKey]?: PanelValueOf<K> };

/** Stores `value` under `key` when the table allows it; false when it does not. */
function assign<K extends PanelKey>(
  draft: Draft,
  key: K,
  value: unknown,
): boolean {
  if (!isPanelValueOf(key, value)) return false;
  Object.assign(draft, { [key]: value });
  return true;
}

export function panelSettingsOf(config: ReviewerConfig): PanelSettings {
  const draft: Draft = {};
  for (const key of KEYS) {
    assign(draft, key, valueAt(config, specOf(key).path));
  }
  return config.systemOneProvider === undefined
    ? draft
    : { ...draft, systemOneProvider: config.systemOneProvider };
}

/** The panel values the loader resolves from `raw`: defaults filled in,
 *  anything it would clamp or drop already applied. */
export function resolvePanelSettings(
  raw: Record<string, unknown>,
): PanelSettings {
  return panelSettingsOf(resolveConfig(raw));
}

/** The edit, or the message that refuses it (not allowed by the table, or dropped by the loader). */
export function editOf<K extends PanelKey>(
  key: K,
  choice: PanelChoice,
): PanelEdit | string {
  if (choice.kind === "unset") {
    const unset: PanelEdit = { kind: "unset", key };
    return validatePanelEdit(unset) ?? unset;
  }
  const { value } = choice;
  if (!isPanelValueOf(key, value)) {
    return valueProblem(key, specOf(key), value) ?? `${key} was not understood`;
  }
  // The predicate proved `value` fits `key`; TypeScript cannot pair them across the union.
  const edit = { kind: "set", key, value } as PanelEdit;
  return validatePanelEdit(edit) ?? edit;
}

export const CHANGED =
  "the settings file changed while saving; open the section again and retry";

export function changedSince(
  raw: Record<string, unknown>,
  edit: PanelEdit,
  expected: PanelSettings | undefined,
): boolean {
  return (
    expected !== undefined &&
    !samePanelValue(resolvePanelSettings(raw), expected, edit.key)
  );
}

export function validatePanelEdit(edit: PanelEdit): string | undefined {
  const name: string = edit.key;
  if (!isPanelKey(name)) return `${name} is not a setting the panel edits`;
  const spec = specOf(edit.key);
  if (edit.kind === "unset") {
    return spec.optional === true ? undefined : `${edit.key} cannot be unset`;
  }
  const problem = valueProblem(edit.key, spec, edit.value);
  if (problem !== undefined) return problem;
  if (
    spec.kind === "text" &&
    spec.shape === "file-path" &&
    typeof edit.value === "string"
  ) {
    const unusable = filePathProblem(edit.key, edit.value);
    if (unusable !== undefined) return unusable;
  }
  const resolved = resolvePanelSettings(nest(spec.path, edit.value))[edit.key];
  return resolved === edit.value ? undefined : droppedMessage(edit);
}

function droppedMessage(edit: PanelEdit & { kind: "set" }): string {
  return edit.key === "escalationReviewerModel" &&
    isSystemOneReviewerModel(edit.value)
    ? `${edit.value} is a System One model; the escalation reviewer must be another model`
    : `${edit.key} ${String(edit.value)} would not take effect as written`;
}

/** The config warnings the loader gives `after` that it did not give `before`,
 *  so a warning the file already had is not reported again. */
export function newWarnings(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  const known = new Set(resolveConfig(before).configWarnings ?? []);
  return (resolveConfig(after).configWarnings ?? []).filter(
    (warning) => !known.has(warning),
  );
}

/** The decoded settings, or undefined when `value` is missing, is not an
 *  object, lacks a key the table requires, or holds any value the table does
 *  not allow (an older or odd server). Never a partial result. */
export function decodePanelSettings(value: unknown): PanelSettings | undefined {
  if (!isRecord(value)) return undefined;
  const draft: Draft = {};
  for (const key of KEYS) {
    const field = value[key];
    if (field === undefined) {
      if (specOf(key).optional !== true) return undefined;
    } else if (!assign(draft, key, field)) return undefined;
  }
  if (value.systemOneProvider === undefined) return draft;
  const provider = resolveSystemOneProvider(value.systemOneProvider);
  return provider === undefined
    ? undefined
    : { ...draft, systemOneProvider: provider };
}

export function samePanelValue(
  a: PanelSettings,
  b: PanelSettings,
  key: PanelKey,
): boolean {
  return a[key] === b[key];
}
