import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { combineRuns } from "./combine.mjs";
import { pluginReconciler } from "./combine-reconcile.mjs";
import { runPaths } from "./run-manifest.mjs";
import { claimOutput } from "./run-output.mjs";
import { assert, atomicJSON, readJSON, toJsonl } from "./util.mjs";

/** Write the combined run in the layout `run` produces, so score and export-public read it. */
async function writeCombined(directory, { run, summary, results }) {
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
const document = (path) => readJSON(resolve(path, "results.json"));
export async function combine(a, { bootstrap, seed }) {
  assert(
    a["system-one"] && a.reasoning && a.out,
    "Specify --system-one RUN, --reasoning RUN and --out RUN.",
  );
  const systemOne = await document(a["system-one"]);
  const combined = await combineRuns(systemOne, await document(a.reasoning), {
    reconcile: await pluginReconciler(a, systemOne.run),
    bootstrap,
    seed,
  });
  await writeCombined(a.out, combined);
  console.log(
    `Combined run: ${resolve(a.out, "results.json")} (${combined.results.length} cases, ${combined.summary.routedCount} routed to reasoning).`,
  );
  if (combined.run.dangerSignals === "not recorded")
    console.log(
      "System One safety signals were not recorded in this run; combined without the danger-signal condition.",
    );
}
