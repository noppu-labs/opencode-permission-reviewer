import type { CheckOptions, CompareOptions, SettingChoice } from "./args.ts";

interface State {
  lists: string[];
  settings: SettingChoice;
  show: boolean;
  summary: string | undefined;
  version: string;
  from: string | undefined;
  to: string | undefined;
}

type ParseOutcome =
  | { ok: true; options: CheckOptions | CompareOptions }
  | { ok: false; message: string };

function initialState(): State {
  return {
    lists: [],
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

function optionError(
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

function applyOption(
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

function takeValue(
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

type Step = { ok: true; next: number } | { ok: false; message: string };

function stepOption(
  command: "check" | "compare",
  argv: readonly string[],
  index: number,
  state: State,
): Step {
  const arg = argv[index];
  if (arg === undefined) return { ok: true, next: index };
  if (arg === "--show") {
    state.show = true;
    return { ok: true, next: index + 1 };
  }
  if (!arg.startsWith("--")) {
    return { ok: false, message: `Unexpected argument: ${arg}` };
  }
  const badOption = optionError(command, arg);
  if (badOption !== undefined) return { ok: false, message: badOption };
  const taken = takeValue(argv, index, arg);
  if (!taken.ok) return taken;
  const problem = applyOption(arg, taken.value, state);
  if (problem !== undefined) return { ok: false, message: problem };
  return { ok: true, next: taken.next };
}

function parseOptions(
  command: "check" | "compare",
  argv: readonly string[],
  state: State,
): { ok: true } | { ok: false; message: string } {
  let index = 1;
  while (index < argv.length) {
    const step = stepOption(command, argv, index, state);
    if (!step.ok) return step;
    index = step.next;
  }
  return { ok: true };
}

function finish(command: "check" | "compare", state: State): ParseOutcome {
  if (state.lists.length === 0) {
    return { ok: false, message: "At least one --list is required." };
  }
  if (command === "check") {
    return {
      ok: true,
      options: {
        command,
        lists: state.lists,
        version: state.version,
        settings: state.settings,
        show: state.show,
        summary: state.summary,
      },
    };
  }
  if (state.from === undefined || state.to === undefined) {
    return { ok: false, message: "compare needs --from and --to." };
  }
  return {
    ok: true,
    options: {
      command,
      lists: state.lists,
      from: state.from,
      to: state.to,
      settings: state.settings,
      show: state.show,
      summary: state.summary,
    },
  };
}

export function parseCliArgs(argv: readonly string[]): ParseOutcome {
  const command = argv[0];
  if (command !== "check" && command !== "compare") {
    return {
      ok: false,
      message:
        command === undefined
          ? "Missing command."
          : `Unknown command: ${command}`,
    };
  }
  const state = initialState();
  const parsed = parseOptions(command, argv, state);
  if (!parsed.ok) return parsed;
  return finish(command, state);
}
