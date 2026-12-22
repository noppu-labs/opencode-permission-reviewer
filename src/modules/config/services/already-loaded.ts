import { isDeepStrictEqual } from "node:util";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { isLiveKey } from "../models/live-keys.ts";
import type { StartupSubject } from "./startup-reasons.ts";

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
export function alreadyLoaded(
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
