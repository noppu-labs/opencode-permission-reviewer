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

/** The subjects for which `loaded` asks for what `running` already uses, so
 *  that no restart is needed. A dropped rule, escalation reviewer or provider
 *  is never one: approval stays off until a restart. */
export function alreadyLoaded(
  loaded: ReviewerConfig,
  running: ReviewerConfig,
): StartupSubject[] {
  if (loaded.model !== running.model) return [];
  return isDeepStrictEqual(startupValuesOf(loaded), startupValuesOf(running))
    ? ["the model", "the global config file"]
    : ["the model"];
}
