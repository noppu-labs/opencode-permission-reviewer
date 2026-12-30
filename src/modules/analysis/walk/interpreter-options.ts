// Interpreter options the script-target planner, stdin reader and inline
// program reader share: the shared value options, python, perl and ruby short
// options, and the shell option grammar.

import { UNRESOLVED_EXPANSION } from "../git/git-execution-directory.ts";
import { SHELL_LONG_VALUE_OPTIONS } from "../shell/shell-lexer-tables.ts";
import { shortOptionReading } from "./interpreter-short-options.ts";
import type { InterpreterSpec } from "./interpreter-specs.ts";

const INLINE_CODE_OPTIONS = new Set([
  "-c",
  "-e",
  "--eval",
  "-p",
  "--print",
  "-s",
  "--stdin",
]);

const OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  "-W",
  "-X",
  "-r",
  "--require",
  "--loader",
  "--import",
  "-I",
  "-M",
  "-m",
]);

function matchesOption(token: string, options: ReadonlySet<string>): boolean {
  if (options.has(token)) return true;
  return [...options].some((option) => token.startsWith(`${option}=`));
}

function isInformationFlag(token: string, interpreter: string): boolean {
  return (
    ["--help", "--version"].includes(token) ||
    (["node", "bun", "deno", "tsx"].includes(interpreter) && token === "-v") ||
    (["python", "python3"].includes(interpreter) && token === "-V")
  );
}

// A dash spelling can mean inline code for one runtime and a valued option for
// another (`python -c` runs code, `deno -c` is `--config`): the interpreter
// spec wins.
function runsInlineCode(
  token: string,
  spec: InterpreterSpec | undefined,
): boolean {
  const inlineOption = [...INLINE_CODE_OPTIONS].find((option) =>
    option.startsWith("--")
      ? token === option || token.startsWith(`${option}=`)
      : token.startsWith(option),
  );
  return inlineOption !== undefined && !spec?.valueOptions?.has(inlineOption);
}

export function stopsBeforeTarget(
  token: string,
  interpreter: string,
  spec: InterpreterSpec | undefined,
): boolean {
  return (
    isInformationFlag(token, interpreter) ||
    token === "-" ||
    (spec?.shortOptions !== undefined
      ? shortOptionReading(token, spec)?.ends === true
      : runsInlineCode(token, spec) || token.startsWith("-m")) ||
    (spec?.bailOptions !== undefined && matchesOption(token, spec.bailOptions))
  );
}

/** A bail option such as `bun --cwd` moves where the runtime resolves the
 *  files found before it, so none of them is known to be the file that runs. */
export function discardsEarlierFiles(
  token: string,
  spec: InterpreterSpec | undefined,
): boolean {
  return (
    spec?.bailOptions !== undefined && matchesOption(token, spec.bailOptions)
  );
}

/**
 * How a shell treats a token before its script operand: `stop` when the
 * script cannot be told (inline code, stdin, help), a number for an option and
 * how many of the following tokens it takes as values, undefined for an
 * operand. Clusters (`-eo`, `+x`) are read letter by letter, one value for
 * each `o` or `O`; `--long` options are never clusters.
 */
export function shellOptionValues(token: string): "stop" | number | undefined {
  if (["-", "--help", "--version"].includes(token)) return "stop";
  if (SHELL_LONG_VALUE_OPTIONS.has(token)) return 1;
  if (token.startsWith("--")) return 0;
  if (!/^[-+]./.test(token)) return;
  if (/[cs]/.test(token)) return "stop";
  return token.replace(/[^oO]/g, "").length;
}

/** How many of the following words `option` takes as its value. */
export function valueWords(
  option: string,
  spec: InterpreterSpec | undefined,
): number {
  if (spec?.shortOptions !== undefined)
    return shortOptionReading(option, spec)?.skip ?? 0;
  if (
    OPTIONS_WITH_VALUE.has(option) ||
    spec?.valueOptions?.has(option) === true
  )
    return 1;
  return 0;
}

// Only a path the command names itself is a preload: a package name resolves
// through node_modules and a glob or expansion has no single file.
export function localPreload(value: string | undefined): string | undefined {
  if (value === undefined || UNRESOLVED_EXPANSION.test(value)) return;
  if (value.includes("[")) return;
  return /^(?:\.\.?)?\//.test(value) ? value : undefined;
}

/** The value of a preload option written as `--require=./x`, `--require ./x` or
 *  `-r ./x`, and whether it is the next word; undefined for any other word. */
export function preloadValue(
  token: string,
  next: string | undefined,
  spec: InterpreterSpec | undefined,
): { value: string | undefined; isNext: boolean } | undefined {
  const equals = token.startsWith("--") ? token.indexOf("=") : -1;
  const option = equals > 0 ? token.slice(0, equals) : token;
  if (spec?.preloadOptions?.has(option) !== true) return;
  return equals > 0
    ? { value: token.slice(equals + 1), isNext: false }
    : { value: next, isNext: true };
}

// A script operand that names a file. Bare operands may resolve to manifest
// scripts or package specifiers, so only separator- or extension-bearing
// operands are classified as files; anything else conservatively gathers no
// evidence. Scheme-bearing operands (https:, jsr:, npm:, node:, ...) are
// remote or package references, not local paths; this also rejects
// Windows-style drive paths, which never occur in the supported hosts.
export function pathLikeFileTarget(token: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:/i.test(token)) return false;
  return token.includes("/") || /\.(?:[mc]?[jt]sx?)$/i.test(token);
}

/** The file an operand names as the script, if it names one. */
export function operandTarget(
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
