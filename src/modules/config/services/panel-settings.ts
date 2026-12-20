import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { isRecord } from "../../../utils/is-record.ts";
import {
  type KeySpec,
  PANEL_KEYS,
  type PanelEdit,
  type PanelKey,
  type PanelSettings,
  type PanelValue,
} from "../models/panel-keys.ts";
import { resolveConfig } from "./config.ts";

const KEYS = Object.keys(PANEL_KEYS) as PanelKey[];

function specOf(key: PanelKey): KeySpec {
  return PANEL_KEYS[key];
}

/** One sentence on what stops happening, shown before a change that removes a
 *  safeguard. Kept next to the table, separate from the brake copy in the UI. */
const LOOSENING_COPY: Readonly<Record<PanelKey, string>> = {
  enforcementMode:
    "Observe mode audits policy decisions but never enforces policy rules or actor gates.",
  escalationMode:
    "Escalations will wait for you instead of being denied, so an unattended session can stall on a prompt.",
};

function walk(root: unknown, path: readonly string[]): unknown {
  let node = root;
  for (const step of path) {
    if (!isRecord(node)) return undefined;
    node = node[step];
  }
  return node;
}

function nest(
  path: readonly string[],
  value: unknown,
): Record<string, unknown> {
  let node: unknown = value;
  for (const step of [...path].reverse()) node = { [step]: node };
  return node as Record<string, unknown>;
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

/** The refusal message for `value` as a value of `spec`, or undefined. */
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

export function panelSettingsOf(config: ReviewerConfig): PanelSettings {
  const out: Record<string, PanelValue> = {};
  for (const key of KEYS) {
    const value = walk(config, specOf(key).path);
    if (value !== undefined) out[key] = value as PanelValue;
  }
  return out as PanelSettings;
}

/** The panel values the loader resolves from `raw`: defaults filled in,
 *  anything it would clamp or drop already applied. */
export function resolvePanelSettings(
  raw: Record<string, unknown>,
): PanelSettings {
  return panelSettingsOf(resolveConfig(raw));
}

export function validatePanelEdit(edit: PanelEdit): string | undefined {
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

function loosens(spec: KeySpec, from: unknown, to: PanelValue): boolean {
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
  return loosens(specOf(edit.key), file[edit.key], edit.value)
    ? LOOSENING_COPY[edit.key]
    : undefined;
}

/** The decoded settings, or undefined when `value` is missing, is not an
 *  object, or holds any value the table does not allow (an older or odd
 *  server). Never a partial result. */
export function decodePanelSettings(value: unknown): PanelSettings | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, PanelValue> = {};
  for (const key of KEYS) {
    const field = value[key];
    if (field === undefined) continue;
    if (valueProblem(key, specOf(key), field) !== undefined) return undefined;
    out[key] = field as PanelValue;
  }
  return out as PanelSettings;
}

export function samePanelValue(
  a: PanelSettings,
  b: PanelSettings,
  key: PanelKey,
): boolean {
  return a[key] === b[key];
}
