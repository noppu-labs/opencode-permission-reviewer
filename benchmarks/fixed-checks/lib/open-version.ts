import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord } from "./is-record.ts";

export const PRETEND_HOME = "/pretend/home";
export const PRETEND_PROJECT = "/pretend/home/project";

export interface PluginVersion {
  engine: Pick<
    typeof import("../../../src/modules/review/services/review-engine.ts"),
    "evaluateReview"
  >;
  config: Pick<
    typeof import("../../../src/modules/config/services/config.ts"),
    "resolveConfig"
  >;
  loader: Pick<
    typeof import("../../../src/modules/config/services/loader.ts"),
    "setGlobalConfigPathForTests"
  >;
  commandEvidence: Pick<
    typeof import("../../../src/modules/context/services/command-evidence.ts"),
    "analyzeBashCommand"
  >;
  workdir: Pick<
    typeof import("../../../src/modules/evidence/files/shell-workdir.ts"),
    "statedShellWorkdir"
  >;
  promptContext: Pick<
    typeof import("../../../src/modules/context/services/prompt/context.ts"),
    "buildEvidenceResult"
  >;
}

async function loadModule<T extends Record<string, unknown>>(
  root: string,
  file: string,
  requiredExports: readonly string[],
): Promise<T> {
  const path = resolve(root, file);
  if (!existsSync(path)) throw new Error(`${file} is missing in this version`);
  const raw: unknown = await import(pathToFileURL(path).href);
  const record: Record<string, unknown> = isRecord(raw) ? raw : {};
  const picked: Record<string, unknown> = {};
  for (const name of requiredExports) {
    if (typeof record[name] !== "function") {
      throw new Error(`${file} is missing in this version`);
    }
    picked[name] = record[name];
  }
  return picked as T;
}

export async function openVersion(root: string): Promise<PluginVersion> {
  const [engine, config, loader, commandEvidence, workdir, promptContext] =
    await Promise.all([
      loadModule<PluginVersion["engine"]>(
        root,
        "src/modules/review/services/review-engine.ts",
        ["evaluateReview"],
      ),
      loadModule<PluginVersion["config"]>(
        root,
        "src/modules/config/services/config.ts",
        ["resolveConfig"],
      ),
      loadModule<PluginVersion["loader"]>(
        root,
        "src/modules/config/services/loader.ts",
        ["setGlobalConfigPathForTests"],
      ),
      loadModule<PluginVersion["commandEvidence"]>(
        root,
        "src/modules/context/services/command-evidence.ts",
        ["analyzeBashCommand"],
      ),
      loadModule<PluginVersion["workdir"]>(
        root,
        "src/modules/evidence/files/shell-workdir.ts",
        ["statedShellWorkdir"],
      ),
      loadModule<PluginVersion["promptContext"]>(
        root,
        "src/modules/context/services/prompt/context.ts",
        ["buildEvidenceResult"],
      ),
    ]);
  return { engine, config, loader, commandEvidence, workdir, promptContext };
}
