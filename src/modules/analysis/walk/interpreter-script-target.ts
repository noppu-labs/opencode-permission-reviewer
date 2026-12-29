// Which file an interpreter invocation executes: the token planner that walks
// an argument list to the script operand.

import { elementAt } from "../../../utils/element-at.ts";
import { UNRESOLVED_EXPANSION } from "../git/git-execution-directory.ts";
import {
  discardsEarlierFiles,
  localPreload,
  operandTarget,
  pathLikeFileTarget,
  shellOptionValues,
  stopsBeforeTarget,
  valueWords,
} from "./interpreter-options.ts";
import { inFolder, shortOptionReading } from "./interpreter-short-options.ts";
import {
  INTERPRETER_SPECS,
  type InterpreterSpec,
} from "./interpreter-specs.ts";

// One planner step: stop with the target found so far, or move on, skipping
// `skip` extra tokens consumed as an option value.
type ScanStep =
  { done: true; target: string | undefined } | { done: false; skip: number };

const STOP: ScanStep = { done: true, target: undefined };
const NEXT: ScanStep = { done: false, skip: 0 };
const CONSUME_VALUE: ScanStep = { done: false, skip: 1 };

interface ScanState {
  fileTargetPending: boolean;
  optionsEnded: boolean;
  // `node --test` (or `tsx --test`, which passes it on to node): every
  // path-like operand is a test file.
  testRun: boolean;
  preloads: string[];
  testFiles: string[];
  // The folder a ruby `-C` or `-X` option names.
  folder: string;
}

// `node --test` reads its operands as glob patterns: one holding glob syntax
// names no single file.
const TEST_GLOB_SYNTAX = /[[\]()!+@*?{}]/;

// The `--require=./x` or `-r ./x` spelling of a preload option: the step for
// it, or undefined when the token is not one.
function preloadStep(
  token: string,
  next: string | undefined,
  spec: InterpreterSpec | undefined,
  state: ScanState,
): ScanStep | undefined {
  const options = spec?.preloadOptions;
  if (options === undefined) return;
  const equals = token.startsWith("--") ? token.indexOf("=") : -1;
  const option = equals > 0 ? token.slice(0, equals) : token;
  if (!options.has(option)) return;
  const value = equals > 0 ? token.slice(equals + 1) : next;
  const preload = localPreload(value);
  if (preload !== undefined) state.preloads.push(preload);
  return equals > 0 ? NEXT : CONSUME_VALUE;
}

function shellStep(token: string): ScanStep | undefined {
  const values = shellOptionValues(token);
  if (values === "stop") return STOP;
  return values === undefined ? undefined : { done: false, skip: values };
}

// A word read by the interpreter's own option letters.
function letterStep(
  token: string,
  next: string | undefined,
  spec: InterpreterSpec,
  state: ScanState,
): ScanStep | undefined {
  const reading = shortOptionReading(token, spec);
  if (reading === undefined) return;
  const { letter = "", skip, value = next ?? "" } = reading;
  if (letter !== "" && spec.shortOptions?.folders?.includes(letter))
    state.folder = inFolder(state.folder, value);
  return { done: false, skip };
}

// The step for a token seen before `--`, or undefined when it is an operand.
function optionStep(
  token: string,
  next: string | undefined,
  interpreter: string,
  spec: InterpreterSpec | undefined,
  state: ScanState,
): ScanStep | undefined {
  if (spec?.shellOptions) return shellStep(token);
  if (stopsBeforeTarget(token, interpreter, spec)) {
    if (discardsEarlierFiles(token, spec)) {
      state.preloads = [];
      state.testFiles = [];
    }
    return STOP;
  }
  if (spec?.shortOptions) return letterStep(token, next, spec, state);
  if (spec?.testRunner && token === "--test") {
    state.testRun = true;
    return NEXT;
  }
  const preload = preloadStep(token, next, spec, state);
  if (preload !== undefined) return preload;
  if (spec?.noConsumeOptions?.has(token)) return NEXT;
  if (valueWords(token, spec) > 0) return CONSUME_VALUE;
  if (token.startsWith("-")) return NEXT;
  return;
}

function scanStep(
  token: string,
  next: string | undefined,
  interpreter: string,
  spec: InterpreterSpec | undefined,
  state: ScanState,
): ScanStep {
  if (!state.optionsEnded) {
    if (token === "--") {
      state.optionsEnded = true;
      return NEXT;
    }
    const step = optionStep(token, next, interpreter, spec, state);
    if (step !== undefined) return step;
  } else if (token === "-") return STOP;
  if (state.testRun) {
    if (
      !UNRESOLVED_EXPANSION.test(token) &&
      !TEST_GLOB_SYNTAX.test(token) &&
      pathLikeFileTarget(token)
    )
      state.testFiles.push(token);
    return NEXT;
  }
  if (spec?.fileTargetSubcommands?.has(token) && !state.fileTargetPending) {
    state.fileTargetPending = true;
    return NEXT;
  }
  return {
    done: true,
    target: operandTarget(token, spec, state.fileTargetPending),
  };
}

/**
 * The local files an interpreter invocation runs, in order: the preload files,
 * then the script operand (or the `node --test` operands). `interpreter` is a
 * family name; an argument list whose script cannot be told gives only the
 * preloads found before the point where it was lost, and none at all after a
 * bail option.
 */
export function executedScripts(
  tokens: string[],
  interpreterIndex: number,
  interpreter: string,
): string[] {
  const spec = INTERPRETER_SPECS[interpreter];
  const state: ScanState = {
    fileTargetPending: false,
    optionsEnded: false,
    testRun: false,
    preloads: [],
    testFiles: [],
    folder: "",
  };
  let target: string | undefined;
  for (let index = interpreterIndex + 1; index < tokens.length; index += 1) {
    const step = scanStep(
      elementAt(tokens, index, "tokens"),
      tokens[index + 1],
      interpreter,
      spec,
      state,
    );
    if (step.done) {
      target = step.target;
      break;
    }
    index += step.skip;
  }
  return [
    ...state.preloads,
    ...state.testFiles,
    ...(target === undefined ? [] : [target]),
  ].map((path) => inFolder(state.folder, path));
}
