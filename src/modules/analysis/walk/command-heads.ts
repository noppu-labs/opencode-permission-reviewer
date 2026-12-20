// The head of one segment for the working-directory tracker: the header words before the
// command (keywords, `function NAME`, `coproc`, `!`, `time`), then the command word after
// assignments and the `builtin` and `command` prefixes.

import type { HeaderWord } from "../shell/command-header.ts";
import { commandHeader } from "../shell/command-header.ts";
import { ASSIGNMENT } from "../shell/shell-wrapper-options.ts";

export interface SegmentHead {
  /** Header words in order; `time` is dropped. */
  readonly header: readonly HeaderWord[];
  /** The command word, or undefined when the segment runs none (`command -v`, assignments only). */
  readonly word?: string;
  readonly args: readonly string[];
  /** Whether a command or an assignment follows the header. */
  readonly runs: boolean;
  /** Whether an assignment or a `command`/`builtin` prefix came before the command word. */
  readonly prefixed: boolean;
  /** Whether a `time` word came before the command. After `!`, bash 3.2 runs `time` as the
   *  external program; the walk assumes that for any `time`. */
  readonly timed: boolean;
}

/** A command word that comes from an expansion (a variable, a substitution, a brace expansion
 *  or a glob): it may name any command. */
export function isExpandedWord(word: string): boolean {
  if (word === "[" || word === "[[" || word === "{" || word === "}")
    return false;
  return /[$`{}*?[]/.test(word);
}

export function segmentHead(tokens: readonly string[]): SegmentHead {
  const header: HeaderWord[] = [];
  let index = 0;
  let timed = false;
  for (;;) {
    const scanned = commandHeader(tokens, index);
    header.push(...scanned.header);
    index = scanned.end;
    if (tokens[index] !== "time") break;
    timed = true;
    index += 1;
    if (tokens[index] === "-p") index += 1;
    if (tokens[index] === "--") index += 1;
  }
  const runs = index < tokens.length;
  const assigned = index;
  while (index < tokens.length && ASSIGNMENT.test(tokens[index] ?? ""))
    index += 1;
  const command = commandWord(tokens, index);
  const prefixed =
    index > assigned ||
    (command.word !== undefined && command.word !== tokens[index]);
  return { header, runs, timed, prefixed, ...command };
}

function commandWord(
  tokens: readonly string[],
  start: number,
): { word?: string; args: readonly string[] } {
  let index: number | undefined = start;
  for (;;) {
    const word = tokens[index];
    if (word === "builtin") index += tokens[index + 1] === "--" ? 2 : 1;
    else if (word === "command") index = afterCommandOptions(tokens, index + 1);
    else break;
    if (index === undefined) return { args: [] };
  }
  const word = tokens[index];
  if (word === undefined) return { args: [] };
  return { word, args: tokens.slice(index + 1) };
}

/** The index after `command`'s options, or undefined for `-v` and `-V`, which describe the
 *  command instead of running it. */
function afterCommandOptions(
  tokens: readonly string[],
  start: number,
): number | undefined {
  let index = start;
  for (;;) {
    const option = tokens[index];
    if (option === undefined || !option.startsWith("-") || option === "-")
      return index;
    if (option === "--") return index + 1;
    if (/[vV]/.test(option)) return undefined;
    index += 1;
  }
}

/** `set` options that leave how `cd` resolves alone. */
const PLAIN_SET_OPTION = /^[-+][euxvfnhbmBCHT]*o?$|^--?$/;
const PLAIN_SET_NAMES: ReadonlySet<string> = new Set([
  "errexit",
  "nounset",
  "pipefail",
  "xtrace",
  "verbose",
  "noglob",
  "noclobber",
  "noexec",
  "hashall",
  "braceexpand",
]);
/** `shopt` options that leave how `cd` resolves alone. */
const PLAIN_SHOPTS: ReadonlySet<string> = new Set([
  "nullglob",
  "globstar",
  "dotglob",
  "failglob",
  "nocaseglob",
  "nocasematch",
  "inherit_errexit",
]);

/** Command words whose effect on later commands the walk does not follow, unless their
 *  arguments are on the plain lists below. */
export const STATE_HEADS: ReadonlySet<string> = new Set([
  "alias",
  "enable",
  "set",
  "shopt",
  "trap",
]);

/** Whether the command sets an option, trap or alias the walk does not follow. */
export function setsUnmodelledState(head: SegmentHead): boolean {
  const { word, args } = head;
  if (word === undefined || !STATE_HEADS.has(word)) return false;
  if (word === "alias" || word === "enable") return true;
  if (word === "set")
    return !args.every((arg, index) => plainSetArgument(arg, index, args));
  if (word === "shopt")
    return !args.every((arg) => arg.startsWith("-") || PLAIN_SHOPTS.has(arg));
  // An EXIT trap runs only when the shell exits; any other trap may run between commands.
  return word === "trap" && !trapsExitOnly(args);
}

function plainSetArgument(
  arg: string,
  index: number,
  args: readonly string[],
): boolean {
  // `-o NAME`, also bundled (`-euo NAME`).
  if (
    PLAIN_SET_OPTION.test(args[index - 1] ?? "") &&
    args[index - 1]?.endsWith("o")
  )
    return PLAIN_SET_NAMES.has(arg);
  return PLAIN_SET_OPTION.test(arg);
}

function trapsExitOnly(args: readonly string[]): boolean {
  const signals = args.slice(1);
  return (
    args.length >= 2 &&
    !args[0]?.startsWith("-") &&
    signals.every((signal) => signal === "EXIT" || signal === "0")
  );
}

// Options before the operand: words starting with `-`, other than `-` itself and `--`.
export function leadingOptions(args: readonly string[]): readonly string[] {
  const end = args.findIndex(
    (arg) => !arg.startsWith("-") || arg === "-" || arg === "--",
  );
  return end < 0 ? args : args.slice(0, end);
}

export function lastNamedIndex(parts: readonly string[]): number {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (part !== "" && part !== "." && part !== "..") return index;
  }
  return -1;
}
