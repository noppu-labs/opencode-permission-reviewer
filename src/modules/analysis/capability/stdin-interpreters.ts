// Whether a command is an interpreter that runs the code on its stdin, directly or through `docker exec` and the like.

import { shellBasename } from "../shell/shell-lexer.ts";
import { shellReadsStdin } from "../shell/shell-script-readers.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import { interpreterFamily } from "../walk/executable-family.ts";
import { interpreterReadsStdin } from "../walk/interpreter-stdin.ts";
import { containerCommand } from "./container-exec.ts";

const SHELLS: ReadonlySet<string> = new Set([
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "ash",
]);

/** Per interpreter, the options `interpreterReadsStdin` passes over although
 *  stdin is not run as code: those that print something and exit, and inline
 *  code given in a cluster (`-ne`). */
const NOT_FROM_STDIN: ReadonlyMap<string, RegExp> = new Map([
  ["python", /^-(?:[?hV]|[bBdEiIOPqsSuvx]+[cmhV])|^--help/],
  ["node", /^-h$|^--(?:check|completion-bash|test|v8-options)$/],
  ["ruby", /^-(?:[hv]|[acdlnpsSwW\d]*e)|^--copyright$/],
  ["perl", /^-(?:[?hvV]|[acflnpsStTuUwWX\d]*[eE])/],
]);

/** Whether `words`, one command without its wrappers, runs its stdin as code. */
export function runsStdinAsCode(words: readonly ShellToken[]): boolean {
  return interpreterRunsStdin(containerCommand(words));
}

function interpreterRunsStdin(words: readonly ShellToken[]): boolean {
  const [first, ...rest] = words;
  if (first === undefined) return false;
  const family = interpreterFamily(shellBasename(first.value));
  if (SHELLS.has(family)) return shellReadsStdin(words);
  const excluded = NOT_FROM_STDIN.get(family);
  if (excluded === undefined) return false;
  // The reader looks the interpreter up by name: give it the family's.
  const named = [{ ...first, value: family }, ...rest];
  return interpreterReadsStdin(named) && !hasOption(rest, excluded);
}

/** Whether an option before the first operand or `-` matches. */
function hasOption(words: readonly ShellToken[], option: RegExp): boolean {
  const end = words.findIndex(({ value }) => !/^-./.test(value));
  return words
    .slice(0, end < 0 ? undefined : end)
    .some(({ value }) => option.test(value));
}
