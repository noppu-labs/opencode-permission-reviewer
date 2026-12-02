import { DIFFICULT_SUBSET_FIELDS, pick } from "./public-fields.mjs";

/** What identifies the run in a public export, and, for a relabelled run, the labels that scored it. */
export const provenance = (run) => ({
  runFingerprint: run.fingerprint,
  datasetHash: run.datasetHash,
  pluginSourceSha256: run.source.sourceSha256,
  pinnedCommit: run.source.pinnedCommit,
  harnessSha256: run.harnessSha256,
  track: run.options?.track ?? null,
  repeats: run.options?.repeats ?? null,
  seed: run.options?.seed ?? null,
  ...(run.options?.difficultSubset
    ? {
        difficultSubset: pick(
          run.options.difficultSubset,
          DIFFICULT_SUBSET_FIELDS,
        ),
      }
    : {}),
  ...(run.relabel
    ? {
        labels: {
          labelSet: run.relabel.labelSet,
          corpusSha256: run.relabel.corpusSha256,
          relabelledFrom: run.relabel.from,
        },
      }
    : {}),
});
