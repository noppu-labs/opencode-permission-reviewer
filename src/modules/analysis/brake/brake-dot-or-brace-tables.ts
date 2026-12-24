// The programs and options the check of a request's lone `.` words and braces consults.

import { PROGRAM_RUNNERS } from "../capability/bash-command-tables.ts";
import {
  SHELL_BINARIES,
  SU_BINARIES,
  TRANSPARENT_WRAPPERS,
} from "../shell/shell-lexer-tables.ts";

/** Programs that take a lone `.` as a folder, file or filter to read. */
export const DOT_READERS: ReadonlySet<string> = new Set([
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "jq",
  "yq",
  "ls",
  "find",
  "fd",
  "du",
  "tree",
  "wc",
  "cd",
]);
export const GIT_DOT_READERS: ReadonlySet<string> = new Set([
  "add",
  "status",
  "diff",
  "log",
  "grep",
  "ls-files",
]);

/** Programs that run other programs or shell text, and builtins that change
 *  how the shell reads what comes after. */
export const RUNNERS: ReadonlySet<string> = new Set([
  ...SHELL_BINARIES,
  ...SU_BINARIES,
  ...TRANSPARENT_WRAPPERS,
  ...PROGRAM_RUNNERS.keys(),
  "csh",
  "tcsh",
  "busybox",
  "toybox",
  "chroot",
  "ssh",
  "mosh",
  "autossh",
  "parallel",
  "watch",
  "script",
  "expect",
  "at",
  "batch",
  "crontab",
  "tmux",
  "screen",
  "builtin",
  "noglob",
  "nocorrect",
  "repeat",
  "coproc",
  "setopt",
  "unsetopt",
  "shopt",
  "emulate",
]);

/** An option that marks names as functions. */
const FUNCTION_OPTION = /^[-+]\w*f/;

/** The words that make a program do more than read its arguments or set plain
 *  values: run another program, write or delete files, define a function, or
 *  change how the shell reads what comes after. */
export const ACTING_WORDS: ReadonlyMap<string, RegExp> = new Map([
  ["find", /^-(?:(?:exec|ok)(?:dir)?$|delete$|fprint|fls$)/],
  ["fd", /^-[^-]*[xX]|^--exec/],
  ["rg", /^--(?:pre(?:=|$)|hostname-bin)/],
  ["ag", /^--pag/],
  ["git", /^-[^-]*O|^--(?:op|ou|ext)/],
  ["yq", /^-[^-op]*[is]|^--(?:split|inplace)/],
  ["tree", /^-[^-]*[oR]/],
  ["typeset", FUNCTION_OPTION],
  ["declare", FUNCTION_OPTION],
  ["export", FUNCTION_OPTION],
  ["readonly", FUNCTION_OPTION],
  ["set", /^(?!(?:[-+][Eeuxo]+|errexit|nounset|pipefail)$)/],
]);

/** Commands that may stand next to a jq program with a brace or a `.` in it:
 *  jq can print that text, and none of these runs what it reads. */
export const TEXT_READERS: ReadonlySet<string> = new Set([
  "curl",
  "wget",
  "jq",
  "cat",
  "head",
  "tail",
  "grep",
  "egrep",
  "fgrep",
  "wc",
  "cut",
  "tr",
  "uniq",
  "column",
  "ls",
  "echo",
  "printf",
  "true",
  "cd",
  "for",
  "done",
  "fi",
]);

/** The curl and wget options whose value is only the body they send. */
export const BODY_OPTIONS: ReadonlySet<string> = new Set([
  "data",
  "data-raw",
  "data-binary",
  "data-urlencode",
  "form",
  "json",
  "post-data",
  "body-data",
]);
/** The options whose value may name variables and `--write-out` fields. curl
 *  can print it, so any other brace in it stays unclear. */
export const PRINTED_OPTIONS: ReadonlySet<string> = new Set([
  "header",
  "write-out",
]);
