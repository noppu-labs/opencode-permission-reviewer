// Whether `su` or `sudo` starts a shell of its own, which then reads its commands from stdin.

import { VALUE_OPTIONS } from "../shell/shell-lexer-tables.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import type { PeeledHead } from "../walk/walk-sink.ts";

/** Options of `su` and `runuser` after which no shell starts: help, version,
 *  and runuser's `-u`, which takes a command. */
const SU_NO_SHELL = /^(?:--(?:help|version|user(?:=.*)?)|-[hVu])$/;
/** Those whose value is the next word. */
const SU_VALUE_OPTION =
  /^(?:--(?:shell|group|supp-group|whitelist-environment)|-[^-]*[sgGw])$/;
const SUDO_SHELL_LETTERS: ReadonlyMap<string, RegExp> = new Map([
  ["sudo", /[is]/],
  ["doas", /s/],
]);

/** Whether the arguments of an `su` without `-c` leave its shell to read
 *  stdin: a word after the user's name is an argument of that shell. */
export function suReadsStdin(args: readonly ShellToken[]): boolean {
  let operands = 0;
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]?.value ?? "";
    if (SU_NO_SHELL.test(word)) return false;
    if (word === "--") return operands + args.length - index - 1 <= 1;
    if (!word.startsWith("-")) operands += 1;
    else if (SU_VALUE_OPTION.test(word)) index += 1;
  }
  return operands <= 1;
}

/** Whether a `sudo` or `doas` that has no command starts a shell. */
export function sudoStartsShell({ head, tokens, index }: PeeledHead): boolean {
  const shell = SUDO_SHELL_LETTERS.get(head);
  const valued = VALUE_OPTIONS[head];
  if (shell === undefined || valued === undefined) return false;
  for (let at = index + 1; at < tokens.length; at += 1) {
    const word = tokens[at]?.value ?? "";
    if (word === "--login" || word === "--shell") return true;
    if (shell.test(flagLetters(word, valued))) return true;
    if (valued.has(word)) at += 1;
  }
  return false;
}

/** The letters of a short option word before the first that takes a value. */
function flagLetters(word: string, valued: ReadonlySet<string>): string {
  if (!/^-[^-]/.test(word)) return "";
  const letters = word.slice(1);
  const value = [...letters].findIndex((letter) => valued.has(`-${letter}`));
  return value < 0 ? letters : letters.slice(0, value);
}
