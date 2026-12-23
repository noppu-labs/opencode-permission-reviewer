// Global and project config files in a temporary directory, watched by a live
// settings source as the V2 server watches them.
import { afterEach, beforeEach } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import {
  createLiveSettingsSource,
  type LiveSettingsSource,
} from "../src/modules/config/services/live-settings-source.ts";
import {
  globalConfigPath,
  loadResolvedConfig,
  projectConfigPath,
  setGlobalConfigPathForTests,
} from "../src/modules/config/services/loader.ts";

/** The paths of the running test, and how often `load` was called in it. */
export const files = {
  directory: "",
  globalPath: "",
  projectPath: "",
  loads: 0,
};
let tick: number;

export function write(path: string, text: string): void {
  writeFileSync(path, text);
  tick += 5000;
  utimesSync(path, new Date(Date.now() + tick), new Date(Date.now() + tick));
}

export function loadStartup(): ReviewerConfig {
  return loadResolvedConfig({}, files.directory, "unknown", {
    printConfigWarnings: false,
  });
}

export function load(): ReviewerConfig {
  files.loads++;
  return loadStartup();
}

/** Created before the startup load, as the server does. */
export function source(): LiveSettingsSource {
  let startup: ReviewerConfig | undefined;
  const live = createLiveSettingsSource(
    load,
    [
      { label: "global", path: globalConfigPath() },
      { label: "project", path: projectConfigPath(files.directory) },
    ],
    () => startup ?? loadStartup(),
  );
  startup = loadStartup();
  return live;
}

export const DEGRADED_FILE = [
  "global config file is malformed and was ignored",
];

/** Gives each test of the calling file fresh, absent files and a quiet console. */
export function useLiveSettingsFiles(): void {
  let previousWarn: typeof console.warn;

  beforeEach(() => {
    const directory = mkdtempSync(join(tmpdir(), "live-settings-"));
    mkdirSync(join(directory, ".opencode"));
    files.directory = directory;
    files.globalPath = join(directory, "global.jsonc");
    files.projectPath = projectConfigPath(directory);
    files.loads = 0;
    setGlobalConfigPathForTests(files.globalPath);
    tick = 0;
    previousWarn = console.warn;
    console.warn = (): void => {};
  });

  afterEach(() => {
    console.warn = previousWarn;
    setGlobalConfigPathForTests(undefined);
    rmSync(files.directory, { recursive: true, force: true });
  });
}
