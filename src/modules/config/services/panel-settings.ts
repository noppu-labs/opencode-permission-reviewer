import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { isRecord } from "../../../utils/is-record.ts";
import {
  type KeySpec,
  type NonEmptyPath,
  PANEL_KEYS,
  type PanelEdit,
  type PanelKey,
  type PanelSettings,
  type PanelValueOf,
} from "../models/panel-keys.ts";
import { resolveConfig } from "./config.ts";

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

function describeBounds(spec: KeySpec & { kind: "int" | "number" }): string {
  const noun = spec.kind === "int" ? "an integer" : "a number";
  return `${noun} from ${spec.min} to ${spec.max}`;
}

function numberProblem(
  key: string,
  spec: KeySpec & { kind: "int" | "number" },
  value: unknown,
): string | undefined {
  const typed =
    typeof value === "number" &&
    (spec.kind === "int" ? Number.isInteger(value) : Number.isFinite(value));
  return typed && value >= spec.min && value <= spec.max
    ? undefined
    : `${key} must be ${describeBounds(spec)}`;
}

export function valueProblem(
  key: string,
  spec: KeySpec,
  value: unknown,
): string | undefined {
  switch (spec.kind) {
    case "enum":
      return typeof value === "string" && spec.options.includes(value)
        ? undefined
        : `${key} must be one of ${spec.options.join(", ")}`;
    case "bool":
      return typeof value === "boolean"
        ? undefined
        : `${key} must be on or off`;
    case "int":
    case "number":
      return numberProblem(key, spec, value);
    case "text":
      return typeof value === "string" && value.trim() !== ""
        ? undefined
        : `${key} must be non-empty text`;
  }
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
  return draft;
}

/** The panel values the loader resolves from `raw`: defaults filled in,
 *  anything it would clamp or drop already applied. */
export function resolvePanelSettings(
  raw: Record<string, unknown>,
): PanelSettings {
  return panelSettingsOf(resolveConfig(raw));
}

/** The set edit for `key` and `value`, or the message that refuses it: a value
 *  the table does not allow, or one the loader would not keep. */
export function setEditOf<K extends PanelKey>(
  key: K,
  value: unknown,
): PanelEdit | string {
  if (!isPanelValueOf(key, value)) {
    return valueProblem(key, specOf(key), value) ?? `${key} was not understood`;
  }
  // The predicate proved `value` fits `key`; TypeScript cannot pair them across the union.
  const edit = { kind: "set", key, value } as PanelEdit;
  return validatePanelEdit(edit) ?? edit;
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
  const resolved = resolvePanelSettings(nest(spec.path, edit.value))[edit.key];
  return resolved === edit.value
    ? undefined
    : `${edit.key} ${String(edit.value)} would not take effect as written`;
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
  return draft;
}

export function samePanelValue(
  a: PanelSettings,
  b: PanelSettings,
  key: PanelKey,
): boolean {
  return a[key] === b[key];
}
