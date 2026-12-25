import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const PRETEND_HOME = "/pretend/home";
export const PRETEND_PROJECT = "/pretend/home/project";

export interface PluginVersion {
  engine: typeof import("../../../src/modules/review/services/review-engine.ts");
  config: typeof import("../../../src/modules/config/services/config.ts");
  loader: typeof import("../../../src/modules/config/services/loader.ts");
  commandEvidence: typeof import("../../../src/modules/context/services/command-evidence.ts");
  workdir: typeof import("../../../src/modules/evidence/files/shell-workdir.ts");
  promptContext: typeof import("../../../src/modules/context/services/prompt/context.ts");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function loadModule<T>(
  root: string,
  file: string,
  requiredExports: readonly string[],
): Promise<T> {
  const path = resolve(root, file);
  if (!existsSync(path)) throw new Error(`${file} is missing in this version`);
  const raw: unknown = await import(pathToFileURL(path).href);
  const record: Record<string, unknown> = isRecord(raw) ? raw : {};
  const complete = requiredExports.every(
    (name) => typeof record[name] === "function",
  );
  if (!complete) throw new Error(`${file} is missing in this version`);
  return raw as T;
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
