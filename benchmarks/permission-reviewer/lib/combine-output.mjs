import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runPaths } from "./run-manifest.mjs";
import { claimOutput } from "./run-output.mjs";
import { atomicJSON, toJsonl } from "./util.mjs";

/** Write the combined run in the layout `run` produces, so score and export-public read it. */
export async function writeCombined(directory, { run, summary, results }) {
  const paths = runPaths(resolve(directory));
  const { fingerprint, ...manifest } = run;
  await claimOutput(paths, false, manifest, fingerprint);
  const now = new Date().toISOString();
  const event = (value) => ({ ...value, at: now });
  const lines = [
    event({
      event: "run-start",
      fingerprint,
      resume: false,
      remaining: 0,
      previousHTTPAttempts: 0,
    }),
    event({
      event: "run-end",
      complete: true,
      completed: results.length,
      expected: results.length,
    }),
  ];
  await Promise.all([
    writeFile(paths.rowsPath, toJsonl(results), { mode: 0o600 }),
    writeFile(paths.attemptPath, "", { mode: 0o600 }),
    writeFile(paths.eventsPath, toJsonl(lines), { mode: 0o600 }),
    atomicJSON(resolve(directory, "summary.json"), summary),
    atomicJSON(resolve(directory, "results.json"), { run, summary, results }),
  ]);
}
