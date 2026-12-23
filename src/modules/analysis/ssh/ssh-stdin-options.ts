// Whether an ssh hands its own stdin to the remote side, from its options and the words that start it.

import { analyzeSegmentRedirections } from "../shell/shell-effective-commands.ts";
import { skipWrapperArguments } from "../shell/shell-wrapper-options.ts";
import type { PeeledHead } from "../walk/walk-sink.ts";
import {
  beforeExpansion,
  LITERAL_SSH_READING,
  readSshArguments,
  sshValueOption,
} from "./ssh-value-options.ts";

/** `-n` and `-f` read nothing from stdin, `-N` runs nothing on the far side,
 *  and `-G` and `-V` print and exit. */
const NO_STDIN_FLAGS = /[nfNGV]/;
/** `-O` talks to the control master and `-Q` lists algorithms: neither opens a
 *  session. */
const NO_SESSION_OPTIONS: ReadonlySet<string> = new Set(["-O", "-Q"]);

/** Wrappers whose command may not get the stdin they were given. */
const STDIN_TAKERS: ReadonlySet<string> = new Set(["xargs", "watch"]);

/** Whether the commands `heads` start leave stdin to the last of them. */
export function headsPassStdin(heads: readonly PeeledHead[]): boolean {
  return heads.every(({ head }) => !STDIN_TAKERS.has(head));
}

const SSHPASS_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "-f",
  "-d",
  "-p",
  "-P",
]);

/** The `-o` settings that do what `-n`, `-N` and `-f` do, by keyword, with
 *  the value that does it. */
const NO_STDIN_SETTINGS: ReadonlyMap<string, RegExp> = new Map([
  ["stdinnull", /^(?:yes|true)$/i],
  ["sessiontype", /^none$/i],
  ["forkafterauthentication", /^(?:yes|true)$/i],
]);

/** Whether the `ssh` at `sshIndex` of `words` is the command they run and gets
 *  their stdin: after wrappers that pass it on or one `sshpass`. Not when it is
 *  an operand (`grep ssh file`) or follows `xargs` or `watch`. */
export function isSshCommand(
  words: readonly string[],
  sshIndex: number,
): boolean {
  const last = commandHead(words.slice(0, sshIndex + 1));
  if (last?.head !== "sshpass") return isLastWord(last);
  const rest = [...last.tokens];
  return isLastWord(
    commandHead(
      rest
        .slice(
          skipWrapperArguments(
            rest,
            last.index,
            "sshpass",
            SSHPASS_VALUE_OPTIONS,
          ),
        )
        .map(({ value }) => value),
    ),
  );
}

/** The command that `words` run, if its wrappers leave it their stdin. */
function commandHead(words: readonly string[]): PeeledHead | undefined {
  const heads: PeeledHead[] = [];
  const tokens = words.map((value) => ({ raw: value, value }));
  analyzeSegmentRedirections({ tokens }, undefined, heads);
  return headsPassStdin(heads) ? heads.at(-1) : undefined;
}

function isLastWord(head: PeeledHead | undefined): boolean {
  return head !== undefined && head.index === head.tokens.length - 1;
}

/** Where the options of an ssh send its stdin: to the command or login shell
 *  on the far side, with `-W` to an address, or nowhere. */
export type StdinRoute = "session" | "address" | "nowhere";

export function stdinRoute(
  words: readonly string[],
  start: number,
): StdinRoute {
  const { destination, remoteCommand } = readSshArguments(
    words,
    start,
    LITERAL_SSH_READING,
  );
  if (destination === undefined) return "nowhere";
  const options = [
    ...optionsIn(words, start, destination),
    ...optionsIn(words, destination + 1, remoteCommand ?? words.length),
  ];
  const drops = options.some(
    ({ flags, option }) =>
      NO_STDIN_FLAGS.test(flags) || NO_SESSION_OPTIONS.has(option),
  );
  if (drops || settingDropsStdin(options)) return "nowhere";
  return options.some(({ option }) => option === "-W") ? "address" : "session";
}

/** One option word: its letters without a value, and the option with a value
 *  that may follow them. */
interface SshOption {
  flags: string;
  option: string;
  value: string;
}

function optionsIn(
  words: readonly string[],
  start: number,
  end: number,
): SshOption[] {
  const options: SshOption[] = [];
  for (let index = start; index < end; index += 1) {
    const word = words[index] ?? "";
    if (word === "--") continue;
    const valued = sshValueOption(word, LITERAL_SSH_READING);
    if (valued === undefined) {
      options.push({ flags: beforeExpansion(word), option: "", value: "" });
      continue;
    }
    const { option, attached } = valued;
    const flags = word.slice(0, word.indexOf(option.charAt(1)));
    options.push({ flags, option, value: attached ?? words[index + 1] ?? "" });
    if (attached === undefined) index += 1;
  }
  return options;
}

/** `-o` takes a line of ssh_config, and the first value given for a keyword
 *  counts. */
function settingDropsStdin(options: readonly SshOption[]): boolean {
  const settings = new Map<string, string>();
  for (const { option, value } of options) {
    if (option !== "-o") continue;
    const [, keyword = "", setting = ""] =
      /^\s*([A-Za-z]+)(?:\s*=\s*|\s+)"?([^"\s]+)/.exec(value) ?? [];
    const key = keyword.toLowerCase();
    if (!settings.has(key)) settings.set(key, setting);
  }
  return [...NO_STDIN_SETTINGS].some(([key, drops]) =>
    drops.test(settings.get(key) ?? ""),
  );
}
