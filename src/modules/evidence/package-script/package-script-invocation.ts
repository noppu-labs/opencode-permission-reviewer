// One package-manager command's script call: manager options, the run
// subcommand and the literal script name.

import { basename } from "node:path";
import { elementAt } from "../../../utils/element-at.ts";

export const MANAGERS: ReadonlySet<string> = new Set([
  "bun",
  "npm",
  "pnpm",
  "yarn",
]);

export interface ScriptInvocation {
  manager: string;
  script: string;
  arguments: string[];
  unresolved?: string;
}

// Options that choose another directory, a workspace or several packages,
// with or without `=value`. Calls that use one are left unresolved.
const DIRECTORY_SELECTION =
  /^(?:--(?:cwd|dir|prefix|workspaces?|ws|workspace-root|include-workspace-root|filter(?:-prod)?|recursive)|-[FCwr]|-ws)(?:=|$)/;
const VALUED_MANAGER_OPTIONS = [
  "--cwd",
  "--dir",
  "--prefix",
  "--workspace",
  "--filter",
  "--filter-prod",
  "-F",
  "-C",
];

// npm 10 and 11 also read `--prefi` as `--prefix`.
const NPM_SHORT_PREFIX = /^--prefi(?:=|$)/;

function selectsDirectory(manager: string, option: string): boolean {
  return (
    DIRECTORY_SELECTION.test(option) ||
    (manager === "npm" && NPM_SHORT_PREFIX.test(option))
  );
}

// npm's `-w <name>` takes a value; pnpm's `-w` (`--workspace-root`) does not.
function takesValue(manager: string, option: string): boolean {
  return (
    VALUED_MANAGER_OPTIONS.includes(option) ||
    (manager === "npm" && (option === "-w" || option === "--prefi"))
  );
}

interface OptionScan {
  cursor: number;
  ambiguous: boolean;
}

function skipManagerOptions(
  manager: string,
  tokens: string[],
  scan: OptionScan,
): void {
  while (tokens[scan.cursor]?.startsWith("-")) {
    const option = elementAt(tokens, scan.cursor, "tokens");
    scan.cursor += 1;
    if (selectsDirectory(manager, option)) scan.ambiguous = true;
    if (takesValue(manager, option)) scan.cursor += 1;
  }
}

/** npm also reads its own options after the script name, up to `--`; the
 *  tokens after `--` belong to the script. */
function npmSelectsAfterScript(scriptArguments: string[]): boolean {
  const end = scriptArguments.indexOf("--");
  return (end < 0 ? scriptArguments : scriptArguments.slice(0, end)).some(
    (token) => selectsDirectory("npm", token),
  );
}

function lifecycleScript(subcommand: string | undefined): string | undefined {
  return ["test", "start", "stop", "restart"].includes(subcommand ?? "")
    ? subcommand
    : undefined;
}

function isScriptName(script: string | undefined): script is string {
  return (
    script !== undefined &&
    script !== "" &&
    !script.startsWith("-") &&
    !/[/$`*?{}<>]/.test(script) &&
    !/\.[cm]?[jt]sx?$/.test(script)
  );
}

export function invocation(tokens: string[]): ScriptInvocation | undefined {
  const manager = basename(tokens[0] ?? "");
  if (!MANAGERS.has(manager)) return;
  const scan: OptionScan = { cursor: 1, ambiguous: false };
  skipManagerOptions(manager, tokens, scan);
  const subcommand = tokens[scan.cursor];
  if (manager === "bun" && subcommand !== "run") return;
  const runs = subcommand === "run" || subcommand === "run-script";
  if (runs) {
    scan.cursor++;
    skipManagerOptions(manager, tokens, scan);
  }
  const script = runs ? tokens[scan.cursor] : lifecycleScript(subcommand);
  if (!isScriptName(script)) return;
  const scriptArguments = tokens.slice(scan.cursor + 1);
  if (manager === "npm" && npmSelectsAfterScript(scriptArguments)) {
    scan.ambiguous = true;
  }
  return {
    manager,
    script,
    arguments: scriptArguments,
    ...(scan.ambiguous
      ? {
          unresolved:
            "runtime directory or workspace selection is not resolved",
        }
      : {}),
  };
}
