import type { SettingChoice } from "./args.ts";

export interface State {
  lists: string[];
  seen: Set<string>;
  settings: SettingChoice;
  show: boolean;
  summary: string | undefined;
  version: string;
  from: string | undefined;
  to: string | undefined;
}

const SINGLE_OPTIONS = new Set([
  "--settings",
  "--version",
  "--from",
  "--to",
  "--summary",
]);

export function newState(): State {
  return {
    lists: [],
    seen: new Set<string>(),
    settings: "both",
    show: false,
    summary: undefined,
    version: ".",
    from: undefined,
    to: undefined,
  };
}

function isSettingChoice(value: string): value is SettingChoice {
  return value === "defaults" || value === "brake-asks" || value === "both";
}

export function optionError(
  command: "check" | "compare",
  arg: string,
): string | undefined {
  if (arg === "--version" && command === "compare") {
    return "--version is not allowed with compare.";
  }
  if ((arg === "--from" || arg === "--to") && command === "check") {
    return `${arg} is not allowed with check.`;
  }
  const allowed =
    command === "check"
      ? ["--list", "--settings", "--summary", "--version"]
      : ["--list", "--settings", "--summary", "--from", "--to"];
  if (!allowed.includes(arg)) return `Unknown option: ${arg}`;
  return undefined;
}

export function singleOptionProblem(
  state: State,
  arg: string,
): string | undefined {
  if (!SINGLE_OPTIONS.has(arg)) return undefined;
  if (state.seen.has(arg)) {
    return `Option ${arg} may be given only once.`;
  }
  state.seen.add(arg);
  return undefined;
}

export function applyOption(
  arg: string,
  value: string,
  state: State,
): string | undefined {
  if (arg === "--list") {
    state.lists.push(value);
    return undefined;
  }
  if (arg === "--settings") {
    if (!isSettingChoice(value)) return `Unknown setting: ${value}`;
    state.settings = value;
    return undefined;
  }
  if (arg === "--summary") {
    state.summary = value;
    return undefined;
  }
  if (arg === "--version") state.version = value;
  else if (arg === "--from") state.from = value;
  else state.to = value;
  return undefined;
}

export function takeValue(
  argv: readonly string[],
  index: number,
  arg: string,
): { ok: true; value: string; next: number } | { ok: false; message: string } {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    return { ok: false, message: `Missing value for ${arg}` };
  }
  return { ok: true, value, next: index + 2 };
}
