import {
  type KeySpec,
  PANEL_KEYS,
  type PanelKey,
  type PanelSettings,
} from "../modules/config/models/panel-keys.ts";
import {
  looseningOf,
  validatePanelEdit,
} from "../modules/config/services/panel-settings.ts";
import { onOff } from "./permissions-menu-rows.ts";
import { type PanelMenuDeps, savePanel } from "./permissions-menu-save.ts";
import {
  type RowSpec,
  rowTitle,
  type Section,
  valueText,
} from "./permissions-menu-sections.ts";

/** The value picked for `spec`, or undefined when the dialog is dismissed. */
async function pick(
  deps: PanelMenuDeps,
  spec: RowSpec,
  keySpec: KeySpec,
  file: PanelSettings,
): Promise<string | boolean | undefined> {
  const stored = file[spec.key];
  if (keySpec.kind === "enum") {
    return deps.dialog.select<string>({
      title: spec.label,
      current: valueText(stored),
      options: keySpec.options.map((option) => ({
        title: option,
        value: option,
      })),
    });
  }
  if (keySpec.kind === "bool") {
    const chosen = await deps.dialog.select<"on" | "off">({
      title: spec.label,
      ...(typeof stored === "boolean" ? { current: onOff(stored) } : {}),
      options: [
        { title: "on", value: "on" },
        { title: "off", value: "off" },
      ],
    });
    return chosen === undefined ? undefined : chosen === "on";
  }
  return undefined;
}

/** One row: pick a value, refuse what the loader would not keep, confirm a
 *  change that loosens the stored value, then write it. The stored value, not
 *  the running one, is the reference, since that is what the edit replaces. */
async function editPanelRow(
  deps: PanelMenuDeps,
  spec: RowSpec,
  running: PanelSettings,
  file: PanelSettings,
): Promise<void> {
  const chosen = await pick(deps, spec, PANEL_KEYS[spec.key], file);
  if (chosen === undefined || chosen === file[spec.key]) return;
  const edit = { kind: "set", key: spec.key, value: chosen } as const;
  const refused = validatePanelEdit(edit);
  if (refused !== undefined) {
    deps.toast({ variant: "warning", message: refused });
    return;
  }
  const warning = looseningOf(edit, file);
  if (warning !== undefined) {
    const confirmed = await deps.dialog.confirm({
      title: `Change ${spec.label.toLowerCase()} to ${valueText(chosen)}?`,
      message: warning,
    });
    if (confirmed !== true) return;
  }
  await savePanel(deps, edit, spec.label.toLowerCase(), running, file);
}

/** A section's rows; reopens after each edit and returns when dismissed. */
export async function openSection(
  deps: PanelMenuDeps,
  section: Section,
): Promise<void> {
  for (;;) {
    const file = deps.readPanel();
    if (file.status === "error") {
      deps.toast({
        variant: "error",
        message: `Could not read the settings: ${file.message}`,
      });
      return;
    }
    // biome-ignore lint/performance/noAwaitInLoops: the section reopens only after the previous edit finished, and reads the settings that edit changed
    const running = (await deps.panelSettings()) ?? file.settings;
    const key = await deps.dialog.select<PanelKey>({
      title: section.title,
      options: section.rows.map((spec) => ({
        title: rowTitle(spec, running, file.settings),
        value: spec.key,
        ...(spec.hint === undefined ? {} : { description: spec.hint }),
      })),
    });
    const spec = section.rows.find((row) => row.key === key);
    if (spec === undefined) return;
    await editPanelRow(deps, spec, running, file.settings);
  }
}
