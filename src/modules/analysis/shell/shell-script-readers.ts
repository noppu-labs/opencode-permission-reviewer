// Which commands read a script from their stdin: a shell given no script file and no command string, and the plain `cat` that passes a heredoc on.

import { shellBasename } from "./shell-lexer.ts";
import {
  SHELL_LONG_VALUE_OPTIONS,
  SHELL_NO_RUN_LONG_OPTIONS,
  STDIN_SCRIPT_SHELLS,
} from "./shell-lexer-tables.ts";
import type { ShellToken } from "./shell-token.ts";

/** What a shell's words before its first operand say. */
interface OptionScan {
  /** `-s`: the script comes from stdin, and the operands that follow are its
   *  arguments. */
  stdinFlag: boolean;
  /** `-c`: the first operand is a command string. */
  command: boolean;
  /** `--version`, `--help`: nothing runs. */
  noRun: boolean;
  /** `-n`, not turned off again after: the script is read and not run. */
  noExec: boolean;
  /** A word names a script file. */
  operand: boolean;
}

/** The options `cat` may have and still pass its stdin on as it is. */
const CAT_PLAIN_OPTION = /^-u+$/;

/** Whether the shell at `from` in `words` reads its script from stdin: with `-s`,
 *  or with neither `-c` nor an operand before the first non-option word.
 *  Where shells disagree on a form, it counts. */
export function shellReadsStdin(
  words: readonly ShellToken[],
  from = 0,
): boolean {
  const head = words[from]?.value ?? "";
  if (!STDIN_SCRIPT_SHELLS.has(shellBasename(head))) return false;
  const scan = scanOptions(words, from + 1);
  if (scan.noRun || scan.noExec) return false;
  return scan.stdinFlag || (!scan.command && !scan.operand);
}

/** Whether `words` are a `cat` that passes its stdin on unchanged: no
 *  options, or `-u`, and no operand or a `-` among them. The text of the other
 *  files comes before or after it, and a missing one is only an error. */
export function catPassesStdin(words: readonly ShellToken[]): boolean {
  const [head, ...rest] = words.map((word) => word.value);
  if (shellBasename(head ?? "") !== "cat") return false;
  let start = 0;
  while (CAT_PLAIN_OPTION.test(rest[start] ?? "")) start += 1;
  const first = rest[start];
  if (first === "--") start += 1;
  else if (first !== "-" && first?.startsWith("-")) return false;
  // BSD cat ends its options at the first operand, GNU cat does not.
  return start === rest.length || rest.includes("-", start);
}

function scanOptions(words: readonly ShellToken[], from: number): OptionScan {
  const scan: OptionScan = {
    stdinFlag: false,
    command: false,
    noRun: false,
    noExec: false,
    operand: false,
  };
  let skip = 0;
  for (let index = from; index < words.length; index += 1) {
    if (skip > 0) {
      skip -= 1;
      continue;
    }
    const taken = scanWord(words, index, scan);
    if (taken === undefined) break;
    skip = taken;
  }
  return scan;
}

/** Notes the word at `index`. Returns the words it takes after itself, or
 *  `undefined` when it ends the options: `-` and `--` make a following word
 *  an operand, and any other plain word is one. An empty word is an argument
 *  after `-s`. Without it a shell refuses the empty script name, and skipping
 *  the word counts that as reading stdin, the strict side. */
function scanWord(
  words: readonly ShellToken[],
  index: number,
  scan: OptionScan,
): number | undefined {
  const word = words[index]?.value ?? "";
  if (word === "") return scan.stdinFlag ? undefined : 0;
  if (word === "-" || word === "--") {
    scan.operand = words.slice(index + 1).some((next) => next.value !== "");
    return undefined;
  }
  if (word.startsWith("--")) return longOption(word, scan);
  if (word.length > 1 && (word.startsWith("-") || word.startsWith("+")))
    return optionCluster(words, index, scan);
  scan.operand = true;
  return undefined;
}

/** The words a long option takes after itself. */
function longOption(word: string, scan: OptionScan): number {
  if (SHELL_NO_RUN_LONG_OPTIONS.has(word)) scan.noRun = true;
  return SHELL_LONG_VALUE_OPTIONS.has(word) ? 1 : 0;
}

/** Notes the letters of the `-abc` or `+abc` cluster at `index` and returns
 *  the words its value letters (`o`, `O`) take after it. `-n` turns reading
 *  without running on, and `+n` and `+o noexec` turn it off again: the last
 *  one given wins. `-o noexec` is left out, so it still counts as running. A
 *  `+` cluster only unsets. */
function optionCluster(
  words: readonly ShellToken[],
  index: number,
  scan: OptionScan,
): number {
  const word = words[index]?.value ?? "";
  const sets = word.startsWith("-");
  let values = 0;
  for (const letter of word.slice(1)) {
    if (letter === "o" || letter === "O") {
      values += 1;
      if (!sets && letter === "o" && words[index + values]?.value === "noexec")
        scan.noExec = false;
    } else noteLetter(letter, sets, scan);
  }
  return values;
}

function noteLetter(letter: string, sets: boolean, scan: OptionScan): void {
  if (letter === "n") scan.noExec = sets;
  else if (!sets) return;
  else if (letter === "s") scan.stdinFlag = true;
  else if (letter === "c") scan.command = true;
}
