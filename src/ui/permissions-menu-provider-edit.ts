import type { ProviderEdit } from "../modules/config/services/provider-edit.ts";
import type { PanelMenuDeps } from "./permissions-menu-save.ts";

/** Splits a comma-separated list: trimmed, empty items dropped, repeats removed. */
export function parseModelIDs(text: string): string[] {
  return [
    ...new Set(
      text
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id !== ""),
    ),
  ];
}

const RESTART = "Applies when OpenCode restarts.";

/** The refusal for `edit`, or the questions to put to the user in order: what
 *  the edit loosens, then any warning it adds. */
async function questions(
  deps: PanelMenuDeps,
  edit: ProviderEdit,
): Promise<{ refused: string } | { unchanged: true } | { asks: string[] }> {
  const preview = await deps.previewProvider(edit);
  if (!preview.ok) return { refused: preview.message };
  if (preview.unchanged === true) return { unchanged: true };
  const warned =
    preview.warnings.length === 0
      ? []
      : [`${preview.warnings.join(" ")} Save anyway?`];
  return { asks: [...(preview.confirmations ?? []), ...warned] };
}

/** Checks `edit`, asks what needs asking, then writes it. The write is refused
 *  if the stored provider changed after the read the questions were based on. */
export async function saveProvider(
  deps: PanelMenuDeps,
  edit: ProviderEdit,
  label: string,
): Promise<void> {
  const fresh = deps.readPanel();
  if (fresh.status === "error") {
    deps.toast({
      variant: "error",
      message: `Could not read the settings: ${fresh.message}`,
    });
    return;
  }
  const plan = await questions(deps, edit);
  if ("refused" in plan) {
    deps.toast({ variant: "warning", message: plan.refused });
    return;
  }
  if ("unchanged" in plan) {
    deps.toast({
      variant: "success",
      message: `${label} is already set that way. Nothing was changed.`,
    });
    return;
  }
  for (const message of plan.asks) {
    // biome-ignore lint/performance/noAwaitInLoops: each question is answered before the next is shown
    const confirmed = await deps.dialog.confirm({
      title: `Change ${label.toLowerCase()}?`,
      message,
    });
    if (confirmed !== true) return;
  }
  const result = await deps.writeProvider(edit, fresh.settings);
  deps.toast(
    result.ok
      ? { variant: "success", message: `Saved to the global file. ${RESTART}` }
      : {
          variant: "error",
          message: `Could not save ${label.toLowerCase()}: ${result.message}`,
        },
  );
}
