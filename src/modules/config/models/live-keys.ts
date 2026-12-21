import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";

/** The config keys that take effect at the next review when the config file
 *  changes. Every other key is built into long-lived objects at startup and
 *  applies when OpenCode restarts. */
// biome-ignore lint/nursery/useExplicitType: `as const satisfies` keeps the literal keys LiveKey derives from
export const LIVE_KEYS = [
  "enforcementMode",
  "reviewBudgetMs",
  "debug",
  "configDegraded",
] as const satisfies readonly (keyof ReviewerConfig)[];

export type LiveKey = (typeof LIVE_KEYS)[number];

/** Every live key is present; an absent value is `undefined`, so a merge
 *  overrides the startup value instead of keeping it. */
export type LiveSettings = {
  [K in LiveKey]: ReviewerConfig[K];
};

export function liveSettingsOf(config: ReviewerConfig): LiveSettings {
  return {
    enforcementMode: config.enforcementMode,
    reviewBudgetMs: config.reviewBudgetMs,
    debug: config.debug,
    configDegraded: config.configDegraded,
  };
}

/** Whether a value a file sets for `key` is one the loader honors; the loader
 *  replaces any other with a default. */
export function isValidLiveValue(key: LiveKey, value: unknown): boolean {
  if (key === "enforcementMode")
    return value === "enforce" || value === "observe";
  if (key === "debug") return typeof value === "boolean";
  if (key === "reviewBudgetMs")
    return typeof value === "number" && Number.isFinite(value);
  return true;
}

/** The one merge of live values into a config: a value is assigned and an
 *  absent one deletes the key, so no `undefined` is left for the serialized
 *  config to carry. Returns a copy. */
export function applyLive(
  base: ReviewerConfig,
  live: LiveSettings,
): ReviewerConfig {
  const merged: ReviewerConfig = {
    ...base,
    enforcementMode: live.enforcementMode,
    debug: live.debug,
  };
  if (live.reviewBudgetMs === undefined) delete merged.reviewBudgetMs;
  else merged.reviewBudgetMs = live.reviewBudgetMs;
  if (live.configDegraded === undefined) delete merged.configDegraded;
  else merged.configDegraded = live.configDegraded;
  return merged;
}
