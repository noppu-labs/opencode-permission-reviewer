import {
  type KeySpec,
  PANEL_KEYS,
  type PanelEdit,
  type PanelKey,
  type PanelSettings,
} from "../modules/config/models/panel-keys.ts";
import { looseningOf } from "../modules/config/services/panel-loosening.ts";
import { editOf } from "../modules/config/services/panel-settings.ts";
import { promptValue } from "./permissions-menu-input.ts";
import { onOff } from "./permissions-menu-rows.ts";
import { type PanelMenuDeps, savePanel } from "./permissions-menu-save.ts";
import {
  type RowSpec,
  rowTitle,
  type Section,
  valueText,
} from "./permissions-menu-sections.ts";

type Choice =
  | { kind: "set"; value: string | number | boolean }
  | { kind: "unset" };

async function pickEnum(
  deps: PanelMenuDeps,
  spec: RowSpec,
  options: readonly string[],
  stored: unknown,
): Promise<string | undefined> {
  return deps.dialog.select<string>({
    title: spec.label,
    current: valueText(stored as string | undefined),
    options: options.map((option) => ({ title: option, value: option })),
  });
}

async function pickBool(
  deps: PanelMenuDeps,
  spec: RowSpec,
  stored: unknown,
): Promise<boolean | undefined> {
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

/** For a key that may be absent and is set: change it or remove it. */
async function changeOrRemove(
  deps: PanelMenuDeps,
  spec: RowSpec,
): Promise<"set" | "unset" | undefined> {
  return deps.dialog.select<"set" | "unset">({
    title: spec.label,
    options: [
      { title: "Change…", value: "set" },
      { title: spec.unsetLabel ?? "Use the default", value: "unset" },
    ],
  });
}

async function pickValue(
  deps: PanelMenuDeps,
  spec: RowSpec,
  keySpec: KeySpec,
  stored: PanelSettings[PanelKey],
): Promise<string | number | boolean | undefined> {
  if (keySpec.kind === "enum")
    return pickEnum(deps, spec, keySpec.options, stored);
  if (keySpec.kind === "bool") return pickBool(deps, spec, stored);
  return promptValue(deps, spec, keySpec, stored);
}

/** What the user chose for `spec`, or undefined when a dialog is dismissed or
 *  the input is refused. */
async function pick(
  deps: PanelMenuDeps,
  spec: RowSpec,
  keySpec: KeySpec,
  file: PanelSettings,
): Promise<Choice | undefined> {
  const stored = file[spec.key];
  if (keySpec.optional === true && stored !== undefined) {
    const action = await changeOrRemove(deps, spec);
    if (action === undefined) return undefined;
    if (action === "unset") return { kind: "unset" };
  }
  const value = await pickValue(deps, spec, keySpec, stored);
  return value === undefined ? undefined : { kind: "set", value };
}

function describeMove(
  spec: RowSpec,
  file: PanelSettings,
  edit: PanelEdit,
): string {
  const to = edit.kind === "set" ? valueText(edit.value) : "not set";
  return `${spec.label} would change from ${valueText(file[spec.key])} to ${to}.`;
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
    message: `${describeMove(spec, fresh.settings, edit)} ${warning}`,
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
  const choice = await pick(deps, spec, PANEL_KEYS[spec.key], file);
  if (choice === undefined) return;
  const edit = editOf(spec.key, choice);
  if (typeof edit === "string") {
    deps.toast({ variant: "warning", message: edit });
    return;
  }
  if (choice.kind === "unset" && spec.unsetNote !== undefined) {
    const confirmed = await deps.dialog.confirm({
      title: `${spec.unsetLabel ?? "Use the default"}?`,
      message: spec.unsetNote,
    });
    if (confirmed !== true) return;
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
