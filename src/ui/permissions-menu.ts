import {
  type EmergencyBrakeSettings,
  sameBrakeSettings,
  withoutAsk,
} from "../kernel/emergency-brake-settings.ts";
import type { PanelSettings } from "../modules/config/models/panel-keys.ts";
import type {
  BrakeSettingsEdit,
  readBrakeSettingsFile,
  writeBrakeSettings,
} from "../modules/config/services/brake-settings-file.ts";
import { editPanelRow, openSection } from "./permissions-menu-edit.ts";
import { editHosts } from "./permissions-menu-hosts.ts";
import { openProviders } from "./permissions-menu-providers.ts";
import {
  HOSTS,
  isSectionRow,
  PROTECTED_CONFIG,
  PROTECTED_CONFIG_ROW,
  type Row,
  rowOptions,
  SECTION_PREFIX,
} from "./permissions-menu-rows.ts";
import {
  type PanelMenuDeps,
  pollServer,
  STALE_SERVER,
} from "./permissions-menu-save.ts";
import { SECTIONS } from "./permissions-menu-section-list.ts";
import { rowTitle } from "./permissions-menu-sections.ts";
import { editSwitch } from "./permissions-menu-switches.ts";

export interface PermissionsMenuDeps extends PanelMenuDeps {
  read(): ReturnType<typeof readBrakeSettingsFile>;
  write(edit: BrakeSettingsEdit): ReturnType<typeof writeBrakeSettings>;
  /** The settings the running reviewer server reports, when it answers. */
  serverSettings(): Promise<EmergencyBrakeSettings | undefined>;
  /** Whether the running server can ask the user about a brake rule. */
  brakeAsk(): Promise<boolean | undefined>;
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
  const canAsk = (await deps.brakeAsk().catch(() => false)) === true;
  const withoutAskExpected = withoutAsk(expected);
  const outcome = await pollServer(deps, async () => {
    const server = await deps.serverSettings();
    return server === undefined
      ? undefined
      : sameBrakeSettings(server, expected) ||
          (!canAsk && sameBrakeSettings(server, withoutAskExpected));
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

async function choose(
  deps: PermissionsMenuDeps,
  row: Row,
  settings: EmergencyBrakeSettings,
  panel: {
    file: ReturnType<PermissionsMenuDeps["readPanel"]>;
    running: PanelSettings | undefined;
  },
): Promise<void> {
  if (row === HOSTS) {
    await editHosts(deps, settings, (edit, done) => save(deps, edit, done));
    return;
  }
  if (row === PROTECTED_CONFIG) {
    if (panel.file.status === "error") {
      deps.toast({
        variant: "error",
        message: `Could not read the settings: ${panel.file.message}`,
      });
      return;
    }
    await editPanelRow(deps, PROTECTED_CONFIG_ROW, panel.running, panel.file);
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
  await editSwitch(deps, row, settings, (edit, done) => save(deps, edit, done));
}

/** The `/permission-reviewer` menu: the emergency brake's switches, trusted
 *  hosts and reviewer config, then one entry per settings section. Reopens
 *  after each choice and returns when the main menu is dismissed. */
export async function openPermissionsMenu(
  deps: PermissionsMenuDeps,
): Promise<void> {
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: the menu reopens only after the previous choice finished, and reads the settings that choice changed
    const [settings, running] = await Promise.all([
      currentSettings(deps),
      deps.panelSettings().catch(() => undefined),
    ]);
    if (settings === undefined) return;
    const file = deps.readPanel();
    const stored =
      file.status === "error"
        ? { status: "ok" as const, settings: running ?? {} }
        : file;
    const row = await deps.dialog.select<Row>({
      title: "Permission reviewer",
      options: rowOptions(
        settings,
        SECTIONS,
        rowTitle(PROTECTED_CONFIG_ROW, running, stored),
      ),
    });
    if (row === undefined) return;
    await choose(deps, row, settings, { file, running });
  }
}
