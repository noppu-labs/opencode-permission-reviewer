import {
  type KeySpec,
  PANEL_KEYS,
  type PanelKey,
  type PanelSettings,
} from "../models/panel-keys.ts";
import { valueAt } from "./panel-settings.ts";
import { valueProblem } from "./panel-values.ts";
import type { InvalidValues, PanelRead } from "./settings-file-io.ts";

const PREVIEW_CHARS = 80;

function preview(value: unknown): string {
  const json = JSON.stringify(value) ?? String(value);
  return json.length > PREVIEW_CHARS
    ? `${json.slice(0, PREVIEW_CHARS)}…`
    : json;
}

/** What the file stores for the key; anything at its `unsetPath` counts. */
function heldValue(raw: Record<string, unknown>, spec: KeySpec): unknown {
  const own = valueAt(raw, spec.path);
  return own === undefined && spec.unsetPath !== undefined
    ? valueAt(raw, spec.unsetPath)
    : own;
}

/** The `invalid` field of a read: the text and enum values `raw` holds that
 *  are not in `settings` or not allowed for the key, resolved from it. */
export function invalidTextField(
  raw: Record<string, unknown>,
  settings: PanelSettings,
): Pick<Extract<PanelRead, { settings: unknown }>, "invalid"> {
  const invalid: { -readonly [K in keyof InvalidValues]: InvalidValues[K] } =
    {};
  for (const key of Object.keys(PANEL_KEYS) as PanelKey[]) {
    const spec: KeySpec = PANEL_KEYS[key];
    const held =
      spec.kind === "text" || spec.kind === "enum"
        ? heldValue(raw, spec)
        : undefined;
    if (held === undefined) continue;
    if (
      settings[key] === undefined ||
      valueProblem(key, spec, held) !== undefined
    )
      invalid[key] = preview(held);
  }
  return Object.keys(invalid).length === 0 ? {} : { invalid };
}
