import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import {
  type FileLiveKey,
  isValidLiveValue,
  keptLiveValue,
  LIVE_KEYS,
  type LiveSettings,
  liveSettingsOf,
} from "../models/live-keys.ts";
import { alreadyLoaded } from "./already-loaded.ts";
import { fileKey } from "./brake-settings-source.ts";
import { type ConfigLayer, readConfigLayer } from "./layer-read.ts";
import {
  type StartupSubject,
  startupValueEntries,
  UNUSABLE_GLOBAL_FILE,
  withRestartEntry,
} from "./startup-reasons.ts";

export interface LiveSettingsSource {
  current(): LiveSettings;
  /** The settings last published, without checking the files again. */
  lastPublished?(): LiveSettings;
}

export interface WatchedLayer {
  readonly label: "global" | "project";
  readonly path: string;
}

interface LayerRead {
  layer: WatchedLayer;
  read: ConfigLayer;
}

const RELOAD_FAILED = "config could not be reloaded";
const FILE_LIVE_KEYS: readonly FileLiveKey[] = LIVE_KEYS.filter(
  (key): key is FileLiveKey => key !== "configDegraded",
);

function lostEntry(layer: WatchedLayer): string {
  return `${layer.label} config file is missing or unusable since it was last read; the last good live settings stay in force`;
}

function globalRead(reads: readonly LayerRead[]): ConfigLayer | undefined {
  return reads.find(({ layer }) => layer.label === "global")?.read;
}

function unusableGlobalFile(reads: readonly LayerRead[]): string[] {
  const status = globalRead(reads)?.status;
  return status === "malformed" || status === "read-error"
    ? [UNUSABLE_GLOBAL_FILE[status]]
    : [];
}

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
 *  replace with a default keeps its last good value. An invalid value that is
 *  read at startup only stays reported until a load that reads the global file
 *  gives a valid one. One that was invalid at startup, or a global file that was
 *  unusable then, keeps the settings degraded until OpenCode restarts or a
 *  readable file asks for what is loaded (`alreadyLoaded`). */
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

  /** The startup-only entries of the last load that saw the global file, which
   *  can be later than `lastGood` while the project file is lost. */
  let startupEntries: readonly string[] | undefined;
  const lastStartupEntries = (): readonly string[] => {
    startupEntries ??= startupValueEntries(startup().configDegraded);
    return startupEntries;
  };

  const lostLayers = (reads: readonly LayerRead[]): WatchedLayer[] =>
    reads
      .filter(
        ({ layer, read: found }) =>
          found.status === "malformed" ||
          found.status === "read-error" ||
          (found.status === "missing" && readable.get(layer.path) === true),
      )
      .map(({ layer }) => layer);

  const accept = (
    reloaded: LiveSettings,
    reads: readonly LayerRead[],
  ): LiveSettings => {
    const last = good();
    const global = globalRead(reads);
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

  const withRestart = (
    settings: LiveSettings,
    settled: readonly StartupSubject[] = [],
  ): LiveSettings => {
    const configDegraded = withRestartEntry(
      settings.configDegraded,
      startup().configDegraded,
      settled,
    );
    return { ...settings, configDegraded };
  };

  const keptWhileLost = (
    loaded: ReviewerConfig,
    lost: readonly WatchedLayer[],
  ): LiveSettings => {
    const entries = [
      ...(loaded.configDegraded ?? []),
      ...lastStartupEntries(),
      ...lost.map(lostEntry),
    ];
    return { ...good(), configDegraded: [...new Set(entries)] };
  };

  const noteReads = (
    loaded: ReviewerConfig,
    reads: readonly LayerRead[],
    lost: readonly WatchedLayer[],
  ): void => {
    for (const { layer, read: found } of reads)
      if (found.status === "ok") readable.set(layer.path, true);
    if (!lost.some((layer) => layer.label === "global"))
      startupEntries = startupValueEntries(loaded.configDegraded);
  };

  const reload = (): LiveSettings => {
    const reads = layers.map((layer) => ({ layer, read: read(layer.path) }));
    let loaded: ReviewerConfig;
    try {
      loaded = load();
    } catch {
      return withRestart({
        ...good(),
        configDegraded: [
          RELOAD_FAILED,
          ...unusableGlobalFile(reads),
          ...lastStartupEntries(),
        ],
      });
    }
    const lost = lostLayers(reads);
    noteReads(loaded, reads, lost);
    if (lost.length === 0) lastGood = accept(liveSettingsOf(loaded), reads);
    const next = lost.length === 0 ? good() : keptWhileLost(loaded, lost);
    return globalRead(reads)?.status === "ok"
      ? withRestart(next, alreadyLoaded(loaded, startup()))
      : withRestart(next);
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
    lastPublished(): LiveSettings {
      return published ?? good();
    },
  };
}
