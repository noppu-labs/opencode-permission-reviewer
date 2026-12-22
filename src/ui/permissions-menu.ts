import {
  type BrakeRule,
  type EmergencyBrakeSettings,
  sameBrakeSettings,
} from "../kernel/emergency-brake-settings.ts";
import type {
  BrakeSettingsEdit,
  readBrakeSettingsFile,
  writeBrakeSettings,
} from "../modules/config/services/brake-settings-file.ts";
import { openSection } from "./permissions-menu-edit.ts";
import { editHosts } from "./permissions-menu-hosts.ts";
import { openProviders } from "./permissions-menu-providers.ts";
import {
  ENABLED,
  HOSTS,
  isSectionRow,
  OFF_WARNINGS,
  onOff,
  type Row,
  RULE_LABELS,
  rowOptions,
  SECTION_PREFIX,
} from "./permissions-menu-rows.ts";
import {
  type PanelMenuDeps,
  pollServer,
  STALE_SERVER,
} from "./permissions-menu-save.ts";
import { SECTIONS } from "./permissions-menu-section-list.ts";

export interface PermissionsMenuDeps extends PanelMenuDeps {
  read(): ReturnType<typeof readBrakeSettingsFile>;
  write(edit: BrakeSettingsEdit): ReturnType<typeof writeBrakeSettings>;
  /** The settings the running reviewer server reports, when it answers. */
  serverSettings(): Promise<EmergencyBrakeSettings | undefined>;
}

/** The settings in force: the server's when it answers, else the global file. */
async function currentSettings(
  deps: PermissionsMenuDeps,
): Promise<EmergencyBrakeSettings | undefined> {
  const server = await deps.serverSettings();
  if (server !== undefined) return server;
  const file = deps.read();
  if (file.status !== "error") return file.settings;
  deps.toast({
    variant: "error",
    message: `Could not read the emergency brake settings: ${file.message}`,
  });
}

/** Warns when the running server has not picked up `expected` after a few polls. */
async function checkServer(
  deps: PermissionsMenuDeps,
  expected: EmergencyBrakeSettings,
): Promise<void> {
  const outcome = await pollServer(deps, async () => {
    const server = await deps.serverSettings();
    return server === undefined
      ? undefined
      : sameBrakeSettings(server, expected);
  });
  if (outcome === "stale") {
    deps.toast({ variant: "warning", message: STALE_SERVER });
  }
}

async function save(
  deps: PermissionsMenuDeps,
  edit: BrakeSettingsEdit,
  done: string,
): Promise<void> {
  const result = await deps.write(edit);
  if (!result.ok) {
    deps.toast({
      variant: "error",
      message: `Could not save emergency brake settings: ${result.message}`,
    });
    return;
  }
  deps.toast({ variant: "success", message: done });
  await checkServer(deps, result.settings);
}

async function editSwitch(
  deps: PermissionsMenuDeps,
  row: BrakeRule | typeof ENABLED,
  settings: EmergencyBrakeSettings,
): Promise<void> {
  const label = row === ENABLED ? "Emergency brake" : RULE_LABELS[row];
  const current = onOff(
    row === ENABLED ? settings.enabled : settings.rules[row],
  );
  const chosen = await deps.dialog.select<"on" | "off">({
    title: label,
    current,
    options: [
      { title: "on", value: "on" },
      { title: "off", value: "off" },
    ],
  });
  if (chosen === undefined || chosen === current) return;
  if (chosen === "off") {
    const confirmed = await deps.dialog.confirm({
      title: `Turn ${label.toLowerCase()} off?`,
      message: OFF_WARNINGS[row],
    });
    if (confirmed !== true) return;
  }
  const value = chosen === "on";
  const edit: BrakeSettingsEdit =
    row === ENABLED
      ? { kind: "enabled", value }
      : { kind: "rule", rule: row, value };
  await save(
    deps,
    edit,
    row === ENABLED ? `${label} ${chosen}` : `${label} check ${chosen}`,
  );
}

async function choose(
  deps: PermissionsMenuDeps,
  row: Row,
  settings: EmergencyBrakeSettings,
): Promise<void> {
  if (row === HOSTS) {
    await editHosts(deps, settings, (edit, done) => save(deps, edit, done));
    return;
  }
  if (isSectionRow(row)) {
    const section = SECTIONS.find(
      (candidate) => `${SECTION_PREFIX}${candidate.id}` === row,
    );
    if (section?.id === "providers") await openProviders(deps);
    else if (section !== undefined) await openSection(deps, section);
    return;
  }
  await editSwitch(deps, row, settings);
}

/** The `/permission-reviewer` menu: the emergency brake's switches and trusted
 *  hosts, then one entry per settings section. Reopens after each choice and
 *  returns when the main menu is dismissed. */
export async function openPermissionsMenu(
  deps: PermissionsMenuDeps,
): Promise<void> {
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: the menu reopens only after the previous choice finished, and reads the settings that choice changed
    const settings = await currentSettings(deps);
    if (settings === undefined) return;
    const row = await deps.dialog.select<Row>({
      title: "Permission reviewer",
      options: rowOptions(settings, SECTIONS),
    });
    if (row === undefined) return;
    await choose(deps, row, settings);
  }
}
