import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import {
  isValidLiveValue,
  type LiveKey,
  type LiveSettings,
  liveSettingsOf,
} from "../models/live-keys.ts";
import { fileKey } from "./brake-settings-source.ts";
import { type ConfigLayer, readConfigLayer } from "./layer-read.ts";

export interface LiveSettingsSource {
  current(): LiveSettings;
}

export interface WatchedLayer {
  readonly label: "global" | "project";
  readonly path: string;
}

const RELOAD_FAILED = "config could not be reloaded";
/** The live keys a file value can set; `configDegraded` is derived. */
const FILE_KEYS: readonly LiveKey[] = [
  "enforcementMode",
  "reviewBudgetMs",
  "debug",
];

/** The live settings of the config `layers`, reloaded through `load` (the same
 *  loader call as at startup, so inline options, the project layer and the
 *  trust boundary apply as they did) only when a layer's file key changes. The
 *  file keys are taken when the source is created, before the startup load, so
 *  no edit in between is missed. `startup` is read on first use.
 *
 *  A reload never relaxes a setting because a source stopped being usable: a
 *  layer that is malformed or unreadable, or that was readable before and is
 *  now missing, keeps the last good values and adds a degraded entry until a
 *  readable file returns; and a value of the global file that the loader would
 *  replace with a default keeps its last good value. */
export function createLiveSettingsSource(
  load: () => ReviewerConfig,
  layers: readonly WatchedLayer[],
  startup: () => ReviewerConfig,
  read: (path: string) => ConfigLayer = readConfigLayer,
): LiveSettingsSource {
  const keyOf = (): string => layers.map((l) => fileKey(l.path)).join("|");
  let key = keyOf();
  const readable = new Map(
    layers.map((l) => [l.path, read(l.path).status === "ok"]),
  );
  let lastGood: LiveSettings | undefined;
  let published: LiveSettings | undefined;
  const good = (): LiveSettings => {
    lastGood ??= liveSettingsOf(startup());
    return lastGood;
  };

  const lostEntries = (
    reads: readonly { layer: WatchedLayer; read: ConfigLayer }[],
  ): string[] =>
    reads
      .filter(
        ({ layer, read: found }) =>
          found.status === "malformed" ||
          found.status === "read-error" ||
          (found.status === "missing" && readable.get(layer.path) === true),
      )
      .map(
        ({ layer }) =>
          `${layer.label} config file is missing or unusable since it was last read; the last good live settings stay in force`,
      );

  const accept = (
    reloaded: LiveSettings,
    reads: readonly { layer: WatchedLayer; read: ConfigLayer }[],
  ): LiveSettings => {
    const last = good();
    const global = reads.find(({ layer }) => layer.label === "global")?.read;
    const keep = (name: LiveKey): boolean =>
      global?.raw[name] !== undefined &&
      !isValidLiveValue(name, global.raw[name]);
    const keepAll = FILE_KEYS.filter(keep);
    return {
      enforcementMode: keepAll.includes("enforcementMode")
        ? last.enforcementMode
        : reloaded.enforcementMode,
      reviewBudgetMs: keepAll.includes("reviewBudgetMs")
        ? last.reviewBudgetMs
        : reloaded.reviewBudgetMs,
      debug: keepAll.includes("debug") ? last.debug : reloaded.debug,
      configDegraded: reloaded.configDegraded,
    };
  };

  const reload = (): LiveSettings => {
    const reads = layers.map((layer) => ({ layer, read: read(layer.path) }));
    let reloaded: LiveSettings;
    try {
      reloaded = liveSettingsOf(load());
    } catch {
      return { ...good(), configDegraded: [RELOAD_FAILED] };
    }
    const lost = lostEntries(reads);
    if (lost.length > 0)
      return {
        ...good(),
        configDegraded: [...(reloaded.configDegraded ?? []), ...lost],
      };
    for (const { layer, read: found } of reads)
      if (found.status === "ok") readable.set(layer.path, true);
    lastGood = accept(reloaded, reads);
    return lastGood;
  };

  return {
    current(): LiveSettings {
      const next = keyOf();
      if (next !== key) {
        key = next;
        published = reload();
      }
      published ??= good();
      return published;
    },
  };
}
