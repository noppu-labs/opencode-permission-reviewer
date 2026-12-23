import type { ConfigLayer } from "./layer-read.ts";
import { UNUSABLE_GLOBAL_FILE } from "./startup-reasons.ts";

export interface WatchedLayer {
  readonly label: "global" | "project";
  readonly path: string;
}

/** What one reload read for each watched layer. */
export interface LayerRead {
  layer: WatchedLayer;
  read: ConfigLayer;
}

export function readOf(
  label: WatchedLayer["label"],
  reads: readonly LayerRead[],
): ConfigLayer | undefined {
  return reads.find(({ layer }) => layer.label === label)?.read;
}

export function unusableGlobalFile(reads: readonly LayerRead[]): string[] {
  const status = readOf("global", reads)?.status;
  return status === "malformed" || status === "read-error"
    ? [UNUSABLE_GLOBAL_FILE[status]]
    : [];
}
