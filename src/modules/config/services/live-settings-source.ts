import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import {
  type FileLiveKey,
  isValidLiveValue,
  keptLiveValue,
  LIVE_KEYS,
  type LiveSettings,
  liveSettingsOf,
} from "../models/live-keys.ts";
import { createSettledSubjects } from "./already-loaded.ts";
import { fileKey } from "./brake-settings-source.ts";
import { type ConfigLayer, readConfigLayer } from "./layer-read.ts";
import {
  lostFileEntry,
  type StartupSubject,
  startupValueEntries,
  withRestartEntry,
} from "./startup-reasons.ts";
import {
  type LayerRead,
  readOf,
  unusableGlobalFile,
  type WatchedLayer,
} from "./watched-layers.ts";

export interface LiveSettingsSource {
  current(): LiveSettings;
  /** The settings last published, without checking the files again. */
  lastPublished?(): LiveSettings;
}

const RELOAD_FAILED = "config could not be reloaded";
// An invalid reasoningReviewerAllowStrictness, sessionSteeringStrictness or
// otherPluginAskStrictness keeps the loader's own result, strict, rather than
// the last good value.
const FILE_LIVE_KEYS: readonly FileLiveKey[] = LIVE_KEYS.filter(
  (key): key is FileLiveKey =>
    key !== "configDegraded" &&
    key !== "reasoningReviewerAllowStrictness" &&
    key !== "sessionSteeringStrictness" &&
    key !== "otherPluginAskStrictness",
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
 *  replace with a default keeps its last good value, except an invalid
 *  reasoningReviewerAllowStrictness, sessionSteeringStrictness or
 *  otherPluginAskStrictness, which takes the loader's result. An invalid value
 *  that is read at startup only stays reported until a load that reads the
 *  global file gives a valid one. One that was invalid at startup, or a global
 *  file that was unusable then, keeps the settings degraded until OpenCode
 *  restarts or a readable file asks for what is loaded
 *  (`createSettledSubjects`). */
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
    const global = readOf("global", reads);
    const project = readOf("project", reads);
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
    settled: readonly StartupSubject[],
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
      ...lost.map((layer) => lostFileEntry(layer.label)),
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

  const settledSubjects = createSettledSubjects(startup);
  const reload = (): LiveSettings => {
    const reads = layers.map((layer) => ({ layer, read: read(layer.path) }));
    const lost = lostLayers(reads);
    let loaded: ReviewerConfig;
    try {
      loaded = load();
    } catch {
      const configDegraded = [
        RELOAD_FAILED,
        ...unusableGlobalFile(reads),
        ...lastStartupEntries(),
      ];
      return withRestart(
        { ...good(), configDegraded },
        settledSubjects(undefined, reads, lost),
      );
    }
    noteReads(loaded, reads, lost);
    if (lost.length === 0) lastGood = accept(liveSettingsOf(loaded), reads);
    const next = lost.length === 0 ? good() : keptWhileLost(loaded, lost);
    return withRestart(next, settledSubjects(loaded, reads, lost));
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
