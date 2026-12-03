import type { Plugin } from "@opencode/plugin/tui";
import {
  type BrakeRule,
  type EmergencyBrakeSettings,
  sameBrakeSettings,
} from "../kernel/emergency-brake-settings.ts";
import {
  type BrakeSettingsEdit,
  readBrakeSettingsFile,
  writeBrakeSettings,
} from "../modules/config/services/brake-settings-file.ts";
import { globalConfigPath } from "../modules/config/services/loader.ts";
import { editHosts } from "./permissions-menu-hosts.ts";
import {
  ENABLED,
  HOSTS,
  type MenuUi,
  OFF_WARNINGS,
  onOff,
  type Row,
  RULE_LABELS,
  rowOptions,
} from "./permissions-menu-rows.ts";

type Context = Parameters<Plugin.Definition["setup"]>[0];

export interface PermissionsMenuDeps extends MenuUi {
  read(): ReturnType<typeof readBrakeSettingsFile>;
  write(edit: BrakeSettingsEdit): ReturnType<typeof writeBrakeSettings>;
  /** The settings the running reviewer server reports, when it answers. */
  serverSettings(): Promise<EmergencyBrakeSettings | undefined>;
  wait(ms: number): Promise<void>;
}

const POLLS = 5;
const POLL_INTERVAL_MS = 500;

const STALE_SERVER =
  "The reviewer server is still using the old settings. It may be running on another machine.";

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
  let answered = false;
  for (let poll = 0; poll < POLLS; poll++) {
    // biome-ignore lint/performance/noAwaitInLoops: polls in sequence, waiting between polls so the server has time to re-read the file
    if (poll > 0) await deps.wait(POLL_INTERVAL_MS);
    const server = await deps.serverSettings();
    if (server === undefined) continue;
    if (sameBrakeSettings(server, expected)) return;
    answered = true;
  }
  if (answered) deps.toast({ variant: "warning", message: STALE_SERVER });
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

/** The `/permission-reviewer` menu: the emergency brake's switches and trusted hosts.
 *  Reopens after each choice and returns when the main menu is dismissed. */
export async function openPermissionsMenu(
  deps: PermissionsMenuDeps,
): Promise<void> {
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: the menu reopens only after the previous choice finished, and reads the settings that choice changed
    const settings = await currentSettings(deps);
    if (settings === undefined) return;
    const row = await deps.dialog.select<Row>({
      title: "Permission reviewer",
      options: rowOptions(settings),
    });
    if (row === undefined) return;
    if (row === HOSTS)
      await editHosts(deps, settings, (edit, done) => save(deps, edit, done));
    else await editSwitch(deps, row, settings);
  }
}

/** The menu's production dependencies: the global config file and real timers. */
export function hostPermissionsDeps(
  base: Pick<PermissionsMenuDeps, "dialog" | "serverSettings"> & {
    toast: Context["ui"]["toast"];
  },
): PermissionsMenuDeps {
  const path = globalConfigPath();
  return {
    dialog: base.dialog,
    toast: (options: Parameters<PermissionsMenuDeps["toast"]>[0]) =>
      base.toast.show(options),
    serverSettings: base.serverSettings,
    read: () => readBrakeSettingsFile(path),
    write: (edit: BrakeSettingsEdit) => writeBrakeSettings(path, edit),
    wait: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
