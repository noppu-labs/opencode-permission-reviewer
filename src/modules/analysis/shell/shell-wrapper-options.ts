// Command-head and wrapper-option skipping for the effective-command walk: keywords, VAR=value assignments, value-taking options and getopt clusters.

import { elementAt } from "../../../utils/element-at.ts";
import { CHROOT_LONG_OPTIONS } from "../walk/gnu-long-option-tables.ts";
import { resolveGnuLongOption } from "../walk/gnu-long-options.ts";
import { COMPOUND_STARTS, headerEnd } from "./command-header.ts";
import {
  JOINING_OPTIONS,
  type JoiningOptions,
  LONE_DASH_OPTION_WRAPPERS,
  VALUE_OPTIONS,
} from "./shell-lexer-tables.ts";
import { type ShellToken, tokenCharIsQuoted } from "./shell-token.ts";

export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
export const NO_VALUE_OPTIONS: ReadonlySet<string> = new Set();

/** Skip keywords, `function NAME` and `coproc NAME <compound>` headers, in
 *  any order, then leading VAR=value assignments (env-style, only at the
 *  head), from `start`. A `coproc` not followed by a name and a compound
 *  command is skipped alone: the next word is then the command. */
export function commandStart(words: ShellToken[], start = 0): number {
  return skipAssignments(
    words,
    headerEnd(
      {
        count: words.length,
        wordAt: (index: number): string =>
          elementAt(words, index, "tokens").value,
        opensCompound: (index: number): boolean => {
          const token = elementAt(words, index, "tokens");
          // A quoted or escaped `{`, `(` or keyword is an ordinary word.
          return (
            COMPOUND_STARTS.has(token.value) &&
            [...token.value].every((_, k) => !tokenCharIsQuoted(token, k))
          );
        },
      },
      start,
    ),
  );
}

function valueOptionsOf(wrapper: string): ReadonlySet<string> {
  return VALUE_OPTIONS[wrapper] ?? NO_VALUE_OPTIONS;
}

/** timeout [OPTION]... DURATION COMMAND [ARG]...: unlike the generic
 *  wrappers, a mandatory non-option DURATION operand sits between the options
 *  and the command, so skip options, then exactly one duration token, and
 *  return the index of the real command tail. With no command left (plain
 *  `timeout 5` just errors) there is nothing to peel to. */
export function timeoutCommandIndex(words: ShellToken[], i: number): number {
  return skipOptions(words, i + 1, valueOptionsOf("timeout")) + 1;
}

/** chroot [OPTION]... NEWROOT [COMMAND [ARG]...]: skip options (long only,
 *  getopt_long rules), then the NEWROOT token, and return the index of the
 *  real command tail. */
export function chrootCommandIndex(words: ShellToken[], i: number): number {
  let j = i + 1;
  while (j < words.length) {
    const opt = elementAt(words, j, "tokens").value;
    if (opt === "--") return j + 2;
    if (!opt.startsWith("-") || opt.length <= 1) return j + 1;
    const long = resolveGnuLongOption(opt, CHROOT_LONG_OPTIONS);
    j += long?.argument === "required" && !long.inlineValue ? 2 : 1;
  }
  return j + 1;
}

/** Skip options up to the first operand, or past a `--`, and return its
 *  index. */
function skipOptions(
  words: ShellToken[],
  start: number,
  valueOpts: ReadonlySet<string>,
): number {
  let j = start;
  while (j < words.length) {
    const opt = elementAt(words, j, "tokens").value;
    if (opt === "--") return j + 1;
    if (!opt.startsWith("-") || opt.length <= 1) return j;
    j = skipWrapperOption(opt, j, valueOpts);
  }
  return j;
}

/** Skip the VAR=value arguments from `start` and return the next index. */
function skipAssignments(words: ShellToken[], start: number): number {
  let i = start;
  while (
    i < words.length &&
    ASSIGNMENT.test(elementAt(words, i, "tokens").value)
  )
    i += 1;
  return i;
}

/** A wrapper that reads a lone `-` as an option ending its options also does
 *  so directly after the `--`. */
function afterDoubleDash(
  words: ShellToken[],
  dashIndex: number,
  wrapper: string,
): number {
  const next = words[dashIndex + 1];
  if (next?.value === "-" && LONE_DASH_OPTION_WRAPPERS.has(wrapper))
    return skipAssignments(words, dashIndex + 2);
  return dashIndex + 1;
}

/** Skip the options of the transparent `wrapper` at `index` and the
 *  env-style VAR=value arguments that may follow it (e.g. `env FOO=bar …`),
 *  and return the index of the wrapped command, with `valueOpts` the options
 *  that take a value. */
export function skipWrapperArguments(
  words: ShellToken[],
  index: number,
  wrapper: string,
  valueOpts: ReadonlySet<string> = valueOptionsOf(wrapper),
): number {
  let i = index + 1;
  while (i < words.length) {
    const opt = elementAt(words, i, "tokens").value;
    if (opt === "--") return afterDoubleDash(words, i, wrapper);
    if (opt === "-" && LONE_DASH_OPTION_WRAPPERS.has(wrapper))
      return skipAssignments(words, i + 1);
    if (ASSIGNMENT.test(opt)) i += 1;
    else if (opt.startsWith("-") && opt.length > 1)
      i = skipWrapperOption(opt, i, valueOpts);
    else return i;
  }
  return i;
}

/** Whether the options of the `wrapper` at `index`, whose command starts at
 *  `end`, make it join its words into a command line: an empty word is then
 *  gone when the shell reads that line. */
export function joinsWords(
  words: readonly ShellToken[],
  index: number,
  end: number,
  wrapper: string,
): boolean {
  const joining = JOINING_OPTIONS[wrapper];
  if (joining === undefined) return false;
  const valueOpts = valueOptionsOf(wrapper);
  let i = index + 1;
  while (i < end) {
    const opt = elementAt(words, i, "tokens").value;
    if (!opt.startsWith("-")) {
      i += 1;
      continue;
    }
    if (isJoiningOption(opt, joining, valueOpts)) return true;
    i = skipWrapperOption(opt, i, valueOpts);
  }
  return false;
}

/** getopt accepts a long option by its first letters, and the letters of a
 *  cluster end at the first one that takes a value. */
function isJoiningOption(
  opt: string,
  joining: JoiningOptions,
  valueOpts: ReadonlySet<string>,
): boolean {
  if (opt.startsWith("--"))
    return opt.length > 3 && joining.long.some((name) => name.startsWith(opt));
  const letters = [...opt.slice(1)];
  const valued = letters.findIndex((letter) => valueOpts.has(`-${letter}`));
  const flags = valued === -1 ? letters : letters.slice(0, valued);
  return flags.some((letter) => joining.letters.includes(letter));
}

/** Short-option clusters follow getopt semantics: a value-taking letter takes
 *  the rest of the cluster as its value (`-uroot`, `-un` where `u` takes `n`)
 *  or, when it is last, the next token (`-nu root`).
 *  Misreading a cluster would swallow the wrapped command or mistake the value
 *  for the executable, so `sudo -nu root rm …` must skip the cluster and
 *  `root` together. */
function skipWrapperOption(
  opt: string,
  index: number,
  valueOpts: ReadonlySet<string>,
): number {
  if (valueOpts.has(opt)) return index + 2;
  if (opt.startsWith("--")) return index + 1;
  const letters = opt.slice(1);
  for (let position = 0; position < letters.length; position += 1) {
    if (valueOpts.has(`-${letters.charAt(position)}`)) {
      return position === letters.length - 1 ? index + 2 : index + 1;
    }
  }
  return index + 1;
}
