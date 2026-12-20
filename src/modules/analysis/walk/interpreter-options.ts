// Interpreter options the script-target planner classifies: those that end the
// search (version and help flags, inline code, `-m` modules, per-runtime bail
// options), the shared spellings that consume the next token, and the shell
// option grammar: a `-abc` or `+abc` cluster consumes one value for each `o`
// or `O` letter, a `c` or `s` letter ends the search, and the long options in
// `SHELL_LONG_VALUE_OPTIONS` consume one value.

import { UNRESOLVED_EXPANSION } from "../git/git-execution-directory.ts";
import { SHELL_LONG_VALUE_OPTIONS } from "../shell/shell-lexer-tables.ts";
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

export const OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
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
    runsInlineCode(token, spec) ||
    token.startsWith("-m") ||
    (spec?.bailOptions !== undefined && matchesOption(token, spec.bailOptions))
  );
}

/** A stop after which no file found so far is known to run from where it was
 *  read: a version or help flag runs nothing, and a bail option such as
 *  `bun --cwd` moves where the runtime resolves it. */
export function discardsEarlierFiles(
  token: string,
  interpreter: string,
  spec: InterpreterSpec | undefined,
): boolean {
  return (
    isInformationFlag(token, interpreter) ||
    (spec?.bailOptions !== undefined && matchesOption(token, spec.bailOptions))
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

// Only a path the command names itself is a preload: a package name resolves
// through node_modules and a glob or expansion has no single file.
export function localPreload(value: string | undefined): string | undefined {
  if (value === undefined || UNRESOLVED_EXPANSION.test(value)) return;
  if (value.includes("[")) return;
  return /^(?:\.\.?)?\//.test(value) ? value : undefined;
}
