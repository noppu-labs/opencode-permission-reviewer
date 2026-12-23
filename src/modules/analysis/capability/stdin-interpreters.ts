// Whether a command runs the code on its stdin: an interpreter without a script of its own, a `source` of it, or the shell `su` starts.

import { isStdinPath } from "../shell/shell-input-redirection.ts";
import { shellBasename } from "../shell/shell-lexer.ts";
import { STDIN_SCRIPT_SHELLS } from "../shell/shell-lexer-tables.ts";
import { shellReadsStdin } from "../shell/shell-script-readers.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import { interpreterFamily } from "../walk/executable-family.ts";
import { interpreterReadsStdin } from "../walk/interpreter-stdin.ts";
import { suReadsStdin } from "./login-shells.ts";

/** Per interpreter, options after which stdin is not run as code although
 *  `interpreterReadsStdin` may say it is: ones that print and exit, inline
 *  code in a cluster (`-ne`), and node's `--check` and `--test`. */
const NOT_FROM_STDIN: ReadonlyMap<string, RegExp> = new Map([
  ["python", /^-(?:[?hV]|[bBdEiIOPqsSuvx]+[cmhV])|^--help/],
  ["node", /^-h$|^--(?:check|completion-bash|test|v8-options)$/],
  ["ruby", /^-(?:[hv]|[acdlnpsSwW\d]*e)|^--copyright$/],
  ["perl", /^-(?:[?hvV]|[acflnpsStTuUwWX\d]*[eE])/],
]);
/** Python's options without a value. `interpreterReadsStdin` takes `-I` for
 *  one with a value and `-s` for inline code. */
const PYTHON_FLAGS = /^-[bBdEiIOPqsSuvx]+$/;

/** Whether `words`, one command without its wrappers, runs its stdin as code. */
export function runsStdinAsCode(words: readonly ShellToken[]): boolean {
  const [first, ...args] = words;
  if (first === undefined) return false;
  if (first.value === "source" || first.value === ".") {
    const [path, next] = args;
    const file = path?.value === "--" ? next : path;
    return file !== undefined && isStdinPath(file.value);
  }
  const family = interpreterFamily(shellBasename(first.value));
  if (family === "su" || family === "runuser") return suReadsStdin(args);
  const operands = beforeStdinPath(args);
  if (STDIN_SCRIPT_SHELLS.has(family))
    return shellReadsStdin([first, ...operands]);
  const excluded = NOT_FROM_STDIN.get(family);
  if (excluded === undefined || hasOption(operands, excluded)) return false;
  const read =
    family === "python"
      ? operands.filter(({ value }) => !PYTHON_FLAGS.test(value))
      : operands;
  // The reader looks the interpreter up by name: give it the family's.
  return interpreterReadsStdin([{ ...first, value: family }, ...read]);
}

/** `bash /dev/stdin a` runs what `bash` does: without that path and what
 *  follows it, an operand left over is the script. */
function beforeStdinPath(args: readonly ShellToken[]): readonly ShellToken[] {
  const at = args.findIndex(({ value }) => isStdinPath(value));
  return at < 0 ? args : args.slice(0, at);
}

/** Whether an option before the first operand or `-` matches. */
function hasOption(words: readonly ShellToken[], option: RegExp): boolean {
  const end = words.findIndex(({ value }) => !/^-./.test(value));
  return words
    .slice(0, end < 0 ? undefined : end)
    .some(({ value }) => option.test(value));
}
