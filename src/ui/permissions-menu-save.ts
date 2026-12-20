import type {
  PanelEdit,
  PanelKey,
  PanelSettings,
} from "../modules/config/models/panel-keys.ts";
import { samePanelValue } from "../modules/config/services/panel-settings.ts";
import type {
  readSettingsFile,
  writeSetting,
} from "../modules/config/services/settings-file.ts";
import type { MenuUi } from "./permissions-menu-rows.ts";

export interface WaitDeps extends MenuUi {
  wait(ms: number): Promise<void>;
}

/** What the menu needs to edit the panel settings. */
export interface PanelMenuDeps extends WaitDeps {
  readPanel(): ReturnType<typeof readSettingsFile>;
  writePanel(edit: PanelEdit): ReturnType<typeof writeSetting>;
  /** The settings the running reviewer server reports, when it answers. */
  panelSettings(): Promise<PanelSettings | undefined>;
  /** Whether the running server picks the key up without restarting. */
  reloadOf(key: PanelKey): "live" | "restart";
}

const POLLS = 5;
const POLL_INTERVAL_MS = 500;

export const STALE_SERVER =
  "The reviewer server is still using the old settings. It may be running on another machine.";

type Poll = "reached" | "stale" | "silent";

/** Asks the server a few times, waiting between asks so it has time to re-read
 *  the file. `reached` answers undefined when the server does not answer. */
export async function pollServer(
  deps: WaitDeps,
  reached: () => Promise<boolean | undefined>,
): Promise<Poll> {
  let answered = false;
  for (let poll = 0; poll < POLLS; poll++) {
    // biome-ignore lint/performance/noAwaitInLoops: polls in sequence, waiting between polls so the server has time to re-read the file
    if (poll > 0) await deps.wait(POLL_INTERVAL_MS);
    const matches = await reached();
    if (matches === undefined) continue;
    if (matches) return "reached";
    answered = true;
  }
  return answered ? "stale" : "silent";
}

const RESTART_NOTE = "Applies when OpenCode restarts.";

async function liveSaved(
  deps: PanelMenuDeps,
  key: PanelKey,
  saved: PanelSettings,
): Promise<void> {
  const outcome = await pollServer(deps, async () => {
    const server = await deps.panelSettings();
    return server === undefined
      ? undefined
      : samePanelValue(server, saved, key);
  });
  if (outcome === "stale") {
    deps.toast({ variant: "warning", message: STALE_SERVER });
    return;
  }
  deps.toast({
    variant: "success",
    message:
      outcome === "reached"
        ? "Applies to the next review."
        : "Saved to the global file.",
  });
}

/** Writes one panel edit. `running` is what the server reports (or the file
 *  when it does not answer) and `file` the stored value before the edit. A
 *  value that already differs between the two is set by a project layer or an
 *  inline option, so no restart note is promised. */
export async function savePanel(
  deps: PanelMenuDeps,
  edit: PanelEdit,
  label: string,
  running: PanelSettings,
  file: PanelSettings,
): Promise<void> {
  const result = await deps.writePanel(edit);
  if (!result.ok) {
    deps.toast({
      variant: "error",
      message: `Could not save ${label}: ${result.message}`,
    });
    return;
  }
  if (deps.reloadOf(edit.key) === "live") {
    await liveSaved(deps, edit.key, result.settings);
    return;
  }
  const overridden = !samePanelValue(running, file, edit.key);
  deps.toast({
    variant: "success",
    message: overridden
      ? "Saved to the global file."
      : `Saved to the global file. ${RESTART_NOTE}`,
  });
}
