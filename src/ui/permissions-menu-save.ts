import type {
  PanelEdit,
  PanelKey,
  PanelSettings,
} from "../modules/config/models/panel-keys.ts";
import { samePanelValue } from "../modules/config/services/panel-settings.ts";
import type { ProviderEdit } from "../modules/config/services/provider-edit.ts";
import type {
  previewProvider,
  writeProvider,
} from "../modules/config/services/provider-file.ts";
import type {
  previewSetting,
  readSettingsFile,
  writeSetting,
} from "../modules/config/services/settings-file.ts";
import type { StoredProvider } from "../modules/config/services/settings-file-io.ts";
import type { MenuUi } from "./permissions-menu-rows.ts";

export interface WaitDeps extends MenuUi {
  wait(ms: number): Promise<void>;
}

/** What the menu needs to edit the panel settings. */
export interface PanelMenuDeps extends WaitDeps {
  readPanel(): ReturnType<typeof readSettingsFile>;
  /** What `writePanel` would answer, without writing. */
  previewPanel(edit: PanelEdit): ReturnType<typeof previewSetting>;
  /** `expected` is the file's settings the caller based its confirmation on;
   *  the write is refused if the file no longer holds that value. */
  writePanel(
    edit: PanelEdit,
    expected?: PanelSettings,
  ): ReturnType<typeof writeSetting>;
  /** What `writeProvider` would answer, without writing. */
  previewProvider(edit: ProviderEdit): ReturnType<typeof previewProvider>;
  /** Like `writePanel`; `expected` is the stored provider the preview read. */
  writeProvider(
    edit: ProviderEdit,
    expected?: StoredProvider,
  ): ReturnType<typeof writeProvider>;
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

const RESTART_NOTE =
  "Applies when OpenCode restarts, unless a project or inline setting decides it.";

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

/** Writes one panel edit. `running` is what the server reports, undefined when
 *  it did not answer, and `file` the value in the file the edit was based on.
 *  A live key whose running value already differs from the file is decided
 *  elsewhere (a project layer, an inline option, or a file edited since
 *  startup), so its change is not waited for. */
export async function savePanel(
  deps: PanelMenuDeps,
  edit: PanelEdit,
  label: string,
  running: PanelSettings | undefined,
  file: PanelSettings,
): Promise<void> {
  const result = await deps.writePanel(edit, file);
  if (!result.ok) {
    deps.toast({
      variant: "error",
      message: `Could not save ${label}: ${result.message}`,
    });
    return;
  }
  const decidedElsewhere =
    running !== undefined && !samePanelValue(running, file, edit.key);
  if (deps.reloadOf(edit.key) === "live" && !decidedElsewhere) {
    await liveSaved(deps, edit.key, result.settings);
  } else {
    deps.toast({
      variant: "success",
      message:
        deps.reloadOf(edit.key) === "live"
          ? "Saved to the global file."
          : `Saved to the global file. ${RESTART_NOTE}`,
    });
  }
  for (const message of result.warnings) {
    deps.toast({ variant: "warning", message });
  }
}
