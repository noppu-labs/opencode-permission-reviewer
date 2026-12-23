// Whether a non-shell interpreter runs what its stdin carries: no script operand, or an explicit `-`.

import { shellBasename } from "../shell/shell-lexer.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import {
  OPTIONS_WITH_VALUE,
  stopsBeforeTarget,
} from "./interpreter-options.ts";
import { INTERPRETER_SPECS } from "./interpreter-specs.ts";

/** The interpreters that take an empty operand as no script at all and run
 *  their stdin. The others stop with an error or run something else. */
const EMPTY_OPERAND_IS_STDIN = new Set(["node", "nodejs", "perl", "ruby"]);

/**
 * Whether the interpreter that `words` start with takes its code from stdin:
 * an operand that means stdin says so, and so does the absence of any
 * operand, with options and the values of the options known to take one
 * skipped. The first other operand, or an option that supplies the code itself
 * (`-c`, `-e`, `-m`) or ends the search, means stdin is data. A first
 * non-option word counts as an operand, so an option whose grammar is not
 * known leaves stdin as data. After `--`, php takes every word as an argument
 * of the script on stdin.
 */
export function interpreterReadsStdin(words: readonly ShellToken[]): boolean {
  const valueAt = (index: number): string => words[index]?.value ?? "";
  const name = shellBasename(valueAt(0));
  const spec = INTERPRETER_SPECS[name];
  const valued = (option: string): boolean =>
    OPTIONS_WITH_VALUE.has(option) || spec?.valueOptions?.has(option) === true;
  const isStdin = (index: number): boolean =>
    index >= words.length ||
    valueAt(index) === "-" ||
    (valueAt(index) === "" && EMPTY_OPERAND_IS_STDIN.has(name));
  for (let index = 1; index < words.length; index += 1) {
    const word = valueAt(index);
    if (isStdin(index)) return true;
    if (word === "--") return name === "php" || isStdin(index + 1);
    if (!word.startsWith("-") || stopsBeforeTarget(word, name, spec))
      return false;
    if (valued(word)) index += 1;
  }
  return true;
}
