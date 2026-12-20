import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { type LiveSettings, liveSettingsOf } from "../models/live-keys.ts";
import { fileKey } from "./brake-settings-source.ts";
import { globalLayerUnusable } from "./trusted-degradation.ts";

export interface LiveSettingsSource {
  current(): LiveSettings;
}

const RELOAD_FAILED = "config could not be reloaded";

/** The live settings of the config files at `paths`, reloaded through `load`
 *  (the same loader call as at startup, so inline options, the project layer
 *  and the trust boundary apply as they did) only when the joined file keys
 *  change. The first `current()` is the live keys of `startup`.
 *
 *  A reload that finds the global file malformed or unreadable keeps the last
 *  good values and publishes only the new `configDegraded`: falling back to
 *  the defaults would loosen the enforcement and escalation modes. */
export function createLiveSettingsSource(
  load: () => ReviewerConfig,
  paths: readonly string[],
  startup: ReviewerConfig,
): LiveSettingsSource {
  const keyOf = (): string => paths.map(fileKey).join("|");
  let key = keyOf();
  let lastGood = liveSettingsOf(startup);
  let published = lastGood;
  return {
    current(): LiveSettings {
      const next = keyOf();
      if (next === key) return published;
      key = next;
      try {
        const reloaded = liveSettingsOf(load());
        if (globalLayerUnusable(reloaded.configDegraded ?? [])) {
          published = { ...lastGood, configDegraded: reloaded.configDegraded };
        } else {
          lastGood = reloaded;
          published = reloaded;
        }
      } catch {
        published = { ...lastGood, configDegraded: [RELOAD_FAILED] };
      }
      return published;
    },
  };
}
