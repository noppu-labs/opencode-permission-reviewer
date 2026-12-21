import type { Plugin } from "@opencode/plugin/tui";
import {
  PANEL_KEYS,
  type PanelEdit,
  type PanelKey,
  type PanelSettings,
} from "../modules/config/models/panel-keys.ts";
import {
  type BrakeSettingsEdit,
  readBrakeSettingsFile,
  writeBrakeSettings,
} from "../modules/config/services/brake-settings-file.ts";
import { globalConfigPath } from "../modules/config/services/loader.ts";
import type { ProviderEdit } from "../modules/config/services/provider-edit.ts";
import {
  previewProvider,
  writeProvider,
} from "../modules/config/services/provider-file.ts";
import {
  previewSetting,
  readSettingsFile,
  writeSetting,
} from "../modules/config/services/settings-file.ts";
import type { StoredProvider } from "../modules/config/services/settings-file-io.ts";
import type { PermissionsMenuDeps } from "./permissions-menu.ts";

type Context = Parameters<Plugin.Definition["setup"]>[0];

/** The menu's production dependencies: the global config file and real timers. */
export function hostPermissionsDeps(
  base: Pick<
    PermissionsMenuDeps,
    "dialog" | "serverSettings" | "panelSettings"
  > & {
    toast: Context["ui"]["toast"];
  },
): PermissionsMenuDeps {
  const path = globalConfigPath();
  return {
    dialog: base.dialog,
    toast: (options: Parameters<PermissionsMenuDeps["toast"]>[0]) =>
      base.toast.show(options),
    serverSettings: base.serverSettings,
    panelSettings: base.panelSettings,
    readPanel: () => readSettingsFile(path),
    writePanel: (edit: PanelEdit, expected?: PanelSettings) =>
      writeSetting(path, edit, expected),
    previewPanel: (edit: PanelEdit) => previewSetting(path, edit),
    previewProvider: (edit: ProviderEdit) => previewProvider(path, edit),
    writeProvider: (edit: ProviderEdit, expected?: StoredProvider) =>
      writeProvider(path, edit, expected),
    reloadOf: (key: PanelKey) => PANEL_KEYS[key].reload,
    read: () => readBrakeSettingsFile(path),
    write: (edit: BrakeSettingsEdit) => writeBrakeSettings(path, edit),
    wait: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
