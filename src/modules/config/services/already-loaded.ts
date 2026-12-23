import { isDeepStrictEqual } from "node:util";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { isLiveKey } from "../models/live-keys.ts";
import type { StartupSubject } from "./startup-reasons.ts";
import { type LayerRead, readOf, type WatchedLayer } from "./watched-layers.ts";

/** The values of a config or of a file's content that apply when OpenCode
 *  restarts: all but the live ones, the emergency brake, which has its own live
 *  source, and the derived warnings. */
function startupValuesOf(values: object): object {
  return Object.fromEntries(
    Object.entries(values).filter(
      ([key]) =>
        !isLiveKey(key) && key !== "emergencyBrake" && key !== "configWarnings",
    ),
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
 *  the load threw. While the project file is lost, a subject that was settled
 *  with it stays settled when the global file gives the same startup values. */
export function createSettledSubjects(
  running: () => ReviewerConfig,
): SettledSubjects {
  let project: object = {};
  /** The startup values in both files when each subject was last settled. */
  const settledWith = new Map<StartupSubject, object[]>();
  return (
    loaded: ReviewerConfig | undefined,
    reads: readonly LayerRead[],
    lost: readonly WatchedLayer[],
  ): StartupSubject[] => {
    const projectLost = lost.some(({ label }) => label === "project");
    if (!projectLost)
      project = startupValuesOf(readOf("project", reads)?.raw ?? {});
    const global = readOf("global", reads);
    if (loaded === undefined || global?.status !== "ok") return [];
    const files = [startupValuesOf(global.raw), project];
    const settled = alreadyLoaded(loaded, running());
    if (!projectLost) {
      for (const name of settled) settledWith.set(name, files);
      return settled;
    }
    const kept = [...settledWith.keys()].filter((name) =>
      isDeepStrictEqual(settledWith.get(name), files),
    );
    return [...settled, ...kept];
  };
}
