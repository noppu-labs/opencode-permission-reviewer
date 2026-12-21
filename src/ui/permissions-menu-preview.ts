import type { PanelEdit } from "../modules/config/models/panel-keys.ts";
import {
  type KeySpec,
  PANEL_KEYS,
} from "../modules/config/models/panel-keys.ts";
import type { PanelMenuDeps } from "./permissions-menu-save.ts";
import type { RowSpec } from "./permissions-menu-sections.ts";

/** For a key whose change can add config warnings: shows what the edit would
 *  add and asks whether to save anyway. True when there is nothing to show, a
 *  preview is not available, or the user accepts; false when declined. */
export async function acceptedWarnings(
  deps: PanelMenuDeps,
  spec: RowSpec,
  edit: PanelEdit,
): Promise<boolean> {
  const keySpec: KeySpec = PANEL_KEYS[edit.key];
  if (edit.kind !== "set" || keySpec.warnsBeforeSaving !== true) return true;
  const preview = await deps.previewPanel(edit);
  if (!preview.ok || preview.warnings.length === 0) return true;
  const confirmed = await deps.dialog.confirm({
    title: `Save ${spec.label.toLowerCase()}?`,
    message: `${preview.warnings.join(" ")} Save anyway?`,
  });
  return confirmed === true;
}
