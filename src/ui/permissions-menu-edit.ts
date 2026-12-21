import {
  type KeySpec,
  PANEL_KEYS,
  type PanelEdit,
  type PanelKey,
  type PanelSettings,
} from "../modules/config/models/panel-keys.ts";
import { looseningOf } from "../modules/config/services/panel-loosening.ts";
import { setEditOf } from "../modules/config/services/panel-settings.ts";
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
): Promise<string | undefined> {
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
  return undefined;
}

/** The stored settings the edit was confirmed against, read fresh because the
 *  file may have changed since the menu opened; a loosening is confirmed
 *  against that read, and the write is refused if the file changes after it.
 *  Undefined when the file cannot be read, the value is already stored, or the
 *  user declines. */
async function confirmedAgainstFile(
  deps: PanelMenuDeps,
  spec: RowSpec,
  edit: PanelEdit,
): Promise<PanelSettings | undefined> {
  const fresh = deps.readPanel();
  if (fresh.status === "error") {
    deps.toast({
      variant: "error",
      message: `Could not read the settings: ${fresh.message}`,
    });
    return undefined;
  }
  if (edit.kind === "set" && fresh.settings[edit.key] === edit.value) {
    deps.toast({
      variant: "success",
      message: `${spec.label} is already ${valueText(edit.value)}. Nothing was changed.`,
    });
    return undefined;
  }
  const warning = looseningOf(edit, fresh.settings);
  if (warning === undefined) return fresh.settings;
  const confirmed = await deps.dialog.confirm({
    title: `Change ${spec.label.toLowerCase()}?`,
    message: warning,
  });
  return confirmed === true ? fresh.settings : undefined;
}

/** One row: pick a value, refuse what the loader would not keep, confirm a
 *  change that loosens the stored value, then write it. */
async function editPanelRow(
  deps: PanelMenuDeps,
  spec: RowSpec,
  running: PanelSettings | undefined,
  file: PanelSettings,
): Promise<void> {
  const chosen = await pick(deps, spec, PANEL_KEYS[spec.key], file);
  if (chosen === undefined) return;
  const edit = setEditOf(spec.key, chosen);
  if (typeof edit === "string") {
    deps.toast({ variant: "warning", message: edit });
    return;
  }
  const stored = await confirmedAgainstFile(deps, spec, edit);
  if (stored === undefined) return;
  await savePanel(deps, edit, spec.label.toLowerCase(), running, stored);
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
    const running = await deps.panelSettings();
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
