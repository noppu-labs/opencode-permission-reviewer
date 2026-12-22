import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import {
  type FileLiveKey,
  isValidLiveValue,
  keptLiveValue,
  LIVE_KEYS,
  type LiveSettings,
  liveSettingsOf,
} from "../models/live-keys.ts";
import { fileKey } from "./brake-settings-source.ts";
import { type ConfigLayer, readConfigLayer } from "./layer-read.ts";
import { isInvalidModelEntry } from "./trusted-degradation.ts";

export interface LiveSettingsSource {
  current(): LiveSettings;
  /** The settings last published, without checking the files again. */
  lastPublished?(): LiveSettings;
}

export interface WatchedLayer {
  readonly label: "global" | "project";
  readonly path: string;
}

const RELOAD_FAILED = "config could not be reloaded";
const MODEL_NEEDS_RESTART =
  "the model was invalid when OpenCode started, so the default model is still in use; restart OpenCode to use the corrected one";
const FILE_LIVE_KEYS: readonly FileLiveKey[] = LIVE_KEYS.filter(
  (key): key is FileLiveKey => key !== "configDegraded",
);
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
 *  replace with a default keeps its last good value. A model that was invalid
 *  at startup keeps the settings degraded until OpenCode restarts. */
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
    const project = reads.find(({ layer }) => layer.label === "project")?.read;
    const accepted: LiveSettings = { ...reloaded };
    const target: Record<string, unknown> = accepted;
    for (const name of FILE_LIVE_KEYS) {
      const asked = global?.raw[name];
      if (asked !== undefined && !isValidLiveValue(name, asked))
        target[name] = keptLiveValue(name, last[name], project?.raw[name]);
    }
    return accepted;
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

  /** `model` is read at startup only, so an invalid one stays replaced by the
   *  default until a restart, whatever the file says now. */
  const withStartupModel = (settings: LiveSettings): LiveSettings => {
    const now = settings.configDegraded ?? [];
    return startup().configDegraded?.some(isInvalidModelEntry) !== true ||
      now.some(isInvalidModelEntry)
      ? settings
      : { ...settings, configDegraded: [...now, MODEL_NEEDS_RESTART] };
  };

  return {
    current(): LiveSettings {
      const next = keyOf();
      if (next !== key) {
        key = next;
        published = withStartupModel(reload());
      }
      published ??= good();
      return published;
    },
    lastPublished(): LiveSettings {
      return published ?? good();
    },
  };
}
