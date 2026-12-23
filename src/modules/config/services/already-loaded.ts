import { isDeepStrictEqual } from "node:util";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { isLiveKey } from "../models/live-keys.ts";
import type { ConfigLayer } from "./layer-read.ts";
import type { StartupSubject } from "./startup-reasons.ts";
import { type LayerRead, readOf, type WatchedLayer } from "./watched-layers.ts";

/** The values that apply when OpenCode restarts: all but the live ones, the
 *  emergency brake, which has its own live source, and the derived warnings. */
function startupValuesOf(config: ReviewerConfig): object {
  const { emergencyBrake: _brake, configWarnings: _warnings, ...rest } = config;
  return Object.fromEntries(
    Object.entries(rest).filter(([key]) => !isLiveKey(key)),
  );
}

const SETTINGS: readonly (StartupSubject & keyof ReviewerConfig)[] = [
  "policyRules",
  "escalationReviewer",
  "systemOneProvider",
];

/** The subjects for which `loaded` asks for what `running` already uses, so
 *  that no restart is needed. After an unusable file that is every startup-only
 *  value, a project file's included. */
function alreadyLoaded(
  loaded: ReviewerConfig,
  running: ReviewerConfig,
): StartupSubject[] {
  const settled: StartupSubject[] = SETTINGS.filter((name) =>
    isDeepStrictEqual(loaded[name], running[name]),
  );
  if (loaded.model === running.model) settled.push("the model");
  if (isDeepStrictEqual(startupValuesOf(loaded), startupValuesOf(running)))
    settled.push("the global config file");
  return settled;
}

type SettledSubjects = (
  loaded: ReviewerConfig | undefined,
  reads: readonly LayerRead[],
  lost: readonly WatchedLayer[],
) => StartupSubject[];

/** The subjects that need no restart after a reload; `loaded` is undefined when
 *  the load threw. While the project file is lost, what was settled with it
 *  stays settled for as long as the global file holds the same. */
export function createSettledSubjects(
  running: () => ReviewerConfig,
): SettledSubjects {
  let project: ConfigLayer["raw"] | undefined;
  let compared: { files: unknown[]; settled: StartupSubject[] } | undefined;
  return (
    loaded: ReviewerConfig | undefined,
    reads: readonly LayerRead[],
    lost: readonly WatchedLayer[],
  ): StartupSubject[] => {
    const projectLost = lost.some(({ label }) => label === "project");
    if (!projectLost) project = readOf("project", reads)?.raw;
    const global = readOf("global", reads);
    if (loaded === undefined || global?.status !== "ok") return [];
    const files = [global.raw, project];
    const settled = alreadyLoaded(loaded, running());
    if (!projectLost) compared = { files, settled };
    else if (compared && isDeepStrictEqual(files, compared.files))
      settled.push(...compared.settled);
    return settled;
  };
}
