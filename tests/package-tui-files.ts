import { TUI_SHIP_PATHS } from "../scripts/tui-ship-paths.ts";

/** The files the package must carry under dist/tui, derived from the list
 *  scripts/copy-tui.ts copies. */
export const TUI_SHIP_FILES: readonly string[] = TUI_SHIP_PATHS.map(
  (path) => `dist/tui/${path}`,
);
