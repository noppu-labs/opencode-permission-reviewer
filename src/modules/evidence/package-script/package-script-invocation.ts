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

// npm's one-letter flags, which it lets run together: `-sC app`.
const NPM_FLAGS: string = /[acdfghlmnpqsvwyBCDEHLOPS?]/.source;
const NPM_LAST_SELECTOR = new RegExp(
  `^-+(?:${NPM_FLAGS}*(?:(?![CLw])${NPM_FLAGS}|LL))?([Cw])(?==|$)`,
);
const NPM_EARLIER_SELECTOR = new RegExp(
  `^-+(?:(?![Cw])${NPM_FLAGS})*([Cw])${NPM_FLAGS}+(?==|$)`,
);
const NPM_DIRECTORY_NAME = /^-+(?=(?:prefix?|workspaces?|ws)(?:=|$))/;

/** An npm option as DIRECTORY_SELECTION spells it. npm takes a name with any
 *  number of dashes. In a run of flags only a `C` or `w` in last place takes
 *  the next token, unless it is the value of a `C`, `w` or `L` before it;
 *  earlier, its value is the flag after it. npm 10 and 11 also read `prefi` as
 *  `prefix`. */
function npmOption(option: string): string {
  return option
    .replace(NPM_LAST_SELECTOR, "-$1")
    .replace(NPM_EARLIER_SELECTOR, "-$1=")
    .replace(NPM_DIRECTORY_NAME, "--")
    .replace(/^--prefi(?==|$)/, "--prefix");
}

// npm's `-w <name>` takes a value; pnpm's `-w` (`--workspace-root`) does not.
function takesValue(manager: string, option: string): boolean {
  return (
    VALUED_MANAGER_OPTIONS.includes(option) ||
    (manager === "npm" && option === "-w")
  );
}

interface OptionScan {
  cursor: number;
  ambiguous: boolean;
  /** A `--` came before the script name, with no option right before it that
   *  could take it as its value. */
  ended: boolean;
}

function skipManagerOptions(
  manager: string,
  tokens: string[],
  scan: OptionScan,
): void {
  while (tokens[scan.cursor]?.startsWith("-")) {
    const written = elementAt(tokens, scan.cursor, "tokens");
    const previous = tokens[scan.cursor - 1];
    const option = manager === "npm" ? npmOption(written) : written;
    scan.cursor += 1;
    if (option === "--" && !previous?.startsWith("-")) scan.ended = true;
    if (DIRECTORY_SELECTION.test(option)) scan.ambiguous = true;
    if (takesValue(manager, option)) scan.cursor += 1;
  }
}

/** npm also reads its own options after the script name, unless a `--` came
 *  before it, and up to a `--`; the tokens after that belong to the script. */
function npmSelectsAfterScript(scriptArguments: string[]): boolean {
  const end = scriptArguments.indexOf("--");
  return (end < 0 ? scriptArguments : scriptArguments.slice(0, end)).some(
    (token) => DIRECTORY_SELECTION.test(npmOption(token)),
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
  const scan: OptionScan = { cursor: 1, ambiguous: false, ended: false };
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
  if (
    manager === "npm" &&
    !scan.ended &&
    npmSelectsAfterScript(scriptArguments)
  )
    scan.ambiguous = true;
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
