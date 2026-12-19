// Which file an interpreter invocation executes: the token planner that walks
// an argument list to the script operand.

import { elementAt } from "../../../utils/element-at.ts";
import { UNRESOLVED_EXPANSION } from "../git/git-execution-directory.ts";
import {
  OPTIONS_WITH_VALUE,
  shellOptionValues,
  stopsBeforeTarget,
} from "./interpreter-options.ts";
import {
  INTERPRETER_SPECS,
  type InterpreterSpec,
} from "./interpreter-specs.ts";

// One planner step: stop with the target found so far, or move on, skipping
// `skip` extra tokens consumed as an option value.
type ScanStep =
  | { done: true; target: string | undefined }
  | { done: false; skip: number };

const STOP: ScanStep = { done: true, target: undefined };
const NEXT: ScanStep = { done: false, skip: 0 };
const CONSUME_VALUE: ScanStep = { done: false, skip: 1 };

interface ScanState {
  fileTargetPending: boolean;
  optionsEnded: boolean;
  // `node --test`: every path-like operand is a test file.
  testRun: boolean;
  preloads: string[];
  testFiles: string[];
}

// `node --test` reads its operands as glob patterns: one holding glob syntax
// names no single file.
const TEST_GLOB_SYNTAX = /[[\]()!+@*?{}]/;

// Only a path the command names itself is a preload: a package name resolves
// through node_modules and a glob or expansion has no single file.
function localPreload(value: string | undefined): string | undefined {
  if (value === undefined || UNRESOLVED_EXPANSION.test(value)) return;
  if (value.includes("[")) return;
  return /^(?:\.\.?)?\//.test(value) ? value : undefined;
}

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

// The step for a token seen before `--`, or undefined when it is an operand.
function optionStep(
  token: string,
  next: string | undefined,
  interpreter: string,
  spec: InterpreterSpec | undefined,
  state: ScanState,
): ScanStep | undefined {
  if (spec?.shellOptions) return shellStep(token);
  if (stopsBeforeTarget(token, interpreter, spec)) return STOP;
  if (interpreter === "node" && token === "--test") {
    state.testRun = true;
    return NEXT;
  }
  const preload = preloadStep(token, next, spec, state);
  if (preload !== undefined) return preload;
  if (spec?.noConsumeOptions?.has(token)) return NEXT;
  if (OPTIONS_WITH_VALUE.has(token) || spec?.valueOptions?.has(token))
    return CONSUME_VALUE;
  if (token.startsWith("-")) return NEXT;
  return;
}

// A script operand that names a file. Bare operands may resolve to manifest
// scripts or package specifiers, so only separator- or extension-bearing
// operands are classified as files; anything else conservatively gathers no
// evidence. Scheme-bearing operands (https:, jsr:, npm:, node:, ...) are
// remote or package references, not local paths; this also rejects
// Windows-style drive paths, which never occur in the supported hosts.
function pathLikeFileTarget(token: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:/i.test(token)) return false;
  return token.includes("/") || /\.(?:[mc]?[jt]sx?)$/i.test(token);
}

function operandTarget(
  token: string,
  spec: InterpreterSpec | undefined,
  fileTargetPending: boolean,
): string | undefined {
  if (UNRESOLVED_EXPANSION.test(token)) return;
  // The first non-option operand after a file-target subcommand is
  // decisive: a path-like token is the executed file, anything else is a
  // manifest script or package reference.
  if (fileTargetPending) return pathLikeFileTarget(token) ? token : undefined;
  if (spec?.directRequiresPathLike && !pathLikeFileTarget(token)) return;
  if (spec?.nonFileSubcommands?.has(token)) return;
  return token;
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
 * preloads found before the point where it was lost.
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
  ];
}
