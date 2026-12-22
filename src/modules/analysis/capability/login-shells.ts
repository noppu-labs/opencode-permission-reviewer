// Whether `su`, `runuser` or `sudo` starts a shell of its own, which then reads its commands from stdin, or the command it runs instead.

import { shellBasename } from "../shell/shell-lexer.ts";
import { VALUE_OPTIONS } from "../shell/shell-lexer-tables.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import type { PeeledHead } from "../walk/walk-sink.ts";

/** Options of `su` and `runuser` after which no shell starts: help, version,
 *  and runuser's `-u`, which takes a command. */
const SU_NO_SHELL = /^(?:--(?:help|version|user(?:=.*)?)|-[hVu])$/;
/** Those whose value is the next word. */
const SU_VALUE_OPTION =
  /^(?:--(?:shell|group|supp-group|whitelist-environment)|-[^-]*[sgGw])$/;
/** The options that `runuser` takes together with `-u`: flags, and those with
 *  a value in the same word or, where the last group is missing, in the next. */
const RUNUSER_OPTION =
  /^(?:-[mpPT]+|--(?:preserve-environment|pty|no-pty)|(?:-[mpPT]*([ugGw])|--(user|group|supp-group|whitelist-environment)(?==|$))(.+)?)$/;
const SESSION_COMMAND = /^--session-command(?==|$)/;
const SUDO_SHELL_LETTERS: ReadonlyMap<string, RegExp> = new Map([
  ["sudo", /[is]/],
  ["doas", /s/],
]);

/** What `words`, one command without its wrappers, run in place of a shell that
 *  reads stdin: the command of `runuser -u app -- cmd`, and `su -c cmd` for
 *  `su --session-command cmd`. `undefined` for any other command. */
export function suCommand(
  words: readonly ShellToken[],
): readonly ShellToken[] | undefined {
  const program = shellBasename(words[0]?.value ?? "");
  if (program !== "su" && program !== "runuser") return;
  return (
    (program === "runuser" ? runuserCommand(words) : undefined) ??
    withCommandOption(words)
  );
}

/** `undefined` without `-u`, or with an option that `-u` does not go with. */
function runuserCommand(
  words: readonly ShellToken[],
): readonly ShellToken[] | undefined {
  let hasUser = false;
  let index = 1;
  while (index < words.length) {
    const word = words[index]?.value ?? "";
    if (word === "--" || !/^-./.test(word)) break;
    const option = runuserOption(word);
    if (option === undefined) return;
    hasUser ||= option.isUser;
    index += option.width;
  }
  if (!hasUser) return;
  return words.slice(words[index]?.value === "--" ? index + 1 : index);
}

/** `width` is the number of words that the option takes. */
function runuserOption(
  word: string,
): { isUser: boolean; width: number } | undefined {
  const option = RUNUSER_OPTION.exec(word);
  if (option === null) return;
  const [, letter, name, value] = option;
  const takesNext = (letter ?? name) !== undefined && value === undefined;
  return {
    isUser: letter === "u" || name === "user",
    width: takesNext ? 2 : 1,
  };
}

function withCommandOption(
  words: readonly ShellToken[],
): readonly ShellToken[] | undefined {
  const at = words.findIndex(
    ({ value }) => value === "--" || SESSION_COMMAND.test(value),
  );
  const found = words[at];
  if (found === undefined || found.value === "--") return;
  const value = found.value.replace(SESSION_COMMAND, "--command");
  return [...words.slice(0, at), { ...found, value }, ...words.slice(at + 1)];
}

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
