import type { CheckOptions, CompareOptions } from "./args.ts";
import {
  applyOption,
  newState,
  optionError,
  type State,
  singleOptionProblem,
  takeValue,
} from "./args-option.ts";

type ParseOutcome =
  | { ok: true; options: CheckOptions | CompareOptions }
  | { ok: false; message: string };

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
  const repeated = singleOptionProblem(state, arg);
  if (repeated !== undefined) return { ok: false, message: repeated };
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
  const state = newState();
  const parsed = parseOptions(command, argv, state);
  if (!parsed.ok) return parsed;
  return finish(command, state);
}
