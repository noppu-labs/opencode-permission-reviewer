// The spellings with which an interpreter is given its program on the command line.

import { OPTIONS_WITH_VALUE } from "../walk/interpreter-options.ts";
import { INTERPRETER_SPECS } from "../walk/interpreter-specs.ts";

/** Options that carry the program, per interpreter family. Clusters read
 *  letter by letter (`-ic`, `-ne`); a leading letter that starts an option
 *  with its own value (`-Mstrict`, `-Wignore`) is left out. */
const INLINE_PROGRAM_OPTION: Readonly<Record<string, RegExp>> = {
  node: /^(?:--(?:eval|print)(?:=|$)|-[pe]{1,2}$)/,
  bun: /^(?:--(?:eval|print)(?:=|$)|-[pe]{1,2}$)/,
  tsx: /^(?:--(?:eval|print)(?:=|$)|-[pe]{1,2}$)/,
  python: /^-(?![WXm])[A-Za-z]*c/,
  perl: /^-(?![MImdDCVxTtWwX])[A-Za-z]*[eE]/,
  ruby: /^-(?![IrCxKWEdwv])[A-Za-z]*e/,
  php: /^-[rRBE]$/,
};

/** Whether the options before the script name give the interpreter its
 *  program. An option after the script belongs to the script. */
export function givesInlineProgram(
  tokens: readonly { value: string }[],
  family: string,
): boolean {
  if (family === "deno") return tokens[1]?.value === "eval";
  const inline = INLINE_PROGRAM_OPTION[family];
  if (inline === undefined) return false;
  const valueOptions = INTERPRETER_SPECS[family]?.valueOptions;
  for (let index = 1; index < tokens.length; index += 1) {
    const value = tokens[index]?.value ?? "";
    if (!value.startsWith("-") || value === "--") return false;
    if (inline.test(value)) return true;
    if (OPTIONS_WITH_VALUE.has(value) || valueOptions?.has(value) === true)
      index += 1;
  }
  return false;
}
