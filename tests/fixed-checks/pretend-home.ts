import { PRETEND_HOME } from "../../benchmarks/fixed-checks/lib/open-version.ts";
import { setGlobalConfigPathForTests } from "../../src/modules/config/services/loader.ts";

const ENV_KEYS = [
  "XDG_CONFIG_HOME",
  "OPENCODE_CONFIG",
  "OPENCODE_CONFIG_DIR",
  "OPENCODE_CONFIG_CONTENT",
] as const;

type EnvKey = (typeof ENV_KEYS)[number];

let savedHome: string | undefined;
const savedEnv: Record<EnvKey, string | undefined> = {
  XDG_CONFIG_HOME: undefined,
  OPENCODE_CONFIG: undefined,
  OPENCODE_CONFIG_DIR: undefined,
  OPENCODE_CONFIG_CONTENT: undefined,
};

export function setUpPretendHome(): void {
  savedHome = process.env.HOME;
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  process.env.HOME = PRETEND_HOME;
  setGlobalConfigPathForTests(
    `${PRETEND_HOME}/.config/opencode/permission-reviewer.jsonc`,
  );
}

export function restorePretendHome(): void {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  setGlobalConfigPathForTests(undefined);
}
