import { TUI_SHIP_PATHS } from "../scripts/tui-ship-paths.ts";

export const TUI_SHIP_FILES: readonly string[] = TUI_SHIP_PATHS.map(
  (path) => `dist/tui/${path}`,
);
