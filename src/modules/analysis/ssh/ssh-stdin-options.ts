// Whether an ssh hands its own stdin to the remote side, from its options and the words that start it.

import { analyzeSegmentRedirections } from "../shell/shell-effective-commands.ts";
import type { PeeledHead } from "../walk/walk-sink.ts";
import { readSshArguments, sshValueOption } from "./ssh-value-options.ts";

/** `-n` and `-f` read nothing from stdin, `-N` runs nothing on the far side,
 *  and `-G` and `-V` print and exit. */
const NO_STDIN_FLAGS = /[nfNGV]/;
/** Options with a value that leave no remote command either: `-W` forwards
 *  stdin to an address, `-O` and `-Q` ask ssh itself. */
const NO_SESSION_OPTIONS: ReadonlySet<string> = new Set(["-W", "-O", "-Q"]);

/** Wrappers whose command does not get the stdin they were given. */
const STDIN_TAKERS: ReadonlySet<string> = new Set(["xargs", "watch"]);

/** Whether the commands `heads` start leave stdin to the last of them. */
export function headsPassStdin(heads: readonly PeeledHead[]): boolean {
  return heads.every(({ head }) => !STDIN_TAKERS.has(head));
}

/** Whether the `ssh` at `sshIndex` of `words` is the command they run, and
 *  passes its stdin to a command or login shell on the far side. */
export function sshPassesStdin(
  words: readonly string[],
  sshIndex: number,
): boolean {
  return isCommand(words, sshIndex) && optionsPassStdin(words, sshIndex + 1);
}

/** Whether `ssh` is in command position, after wrappers or `sshpass`, and
 *  not an operand (`grep ssh file`). */
function isCommand(words: readonly string[], sshIndex: number): boolean {
  const heads: PeeledHead[] = [];
  const tokens = words
    .slice(0, sshIndex + 1)
    .map((value) => ({ raw: value, value }));
  analyzeSegmentRedirections({ tokens }, undefined, heads);
  const last = heads.at(-1);
  if (last === undefined || !headsPassStdin(heads)) return false;
  return last.head === "sshpass" || last.index === last.tokens.length - 1;
}

function optionsPassStdin(words: readonly string[], start: number): boolean {
  const { destination, remoteCommand } = readSshArguments(words, start);
  if (destination === undefined) return false;
  const end = remoteCommand ?? words.length;
  for (let index = start; index < end; index += 1) {
    const word = words[index] ?? "";
    if (index === destination || word === "--") continue;
    const valued = sshValueOption(word);
    if (dropsStdin(word, valued?.option)) return false;
    if (valued !== undefined && valued.attached === undefined) index += 1;
  }
  return true;
}

/** Whether an option word, whose first option with a value is `valued`,
 *  leaves the far side without ssh's stdin. */
function dropsStdin(word: string, valued: string | undefined): boolean {
  if (valued === undefined) return NO_STDIN_FLAGS.test(word);
  const flags = word.slice(0, word.indexOf(valued.charAt(1)));
  return NO_SESSION_OPTIONS.has(valued) || NO_STDIN_FLAGS.test(flags);
}
