// The forms of find that only list or read files.

import type { ReadsOnly } from "./tool-rules.ts";
import type { Variables } from "./variables.ts";
import type { ReadWord } from "./word-reading.ts";

const LEADING_OPTION = /^-[HLPEXx]+$/;
const PLAIN_TEST =
  /^(?:!|\(|\)|,|-(?:a|o|and|or|not|print0?|ls|prune|quit|empty|depth|d|xdev|mount|follow|daystart|true|false|readable|writable|executable|nouser|nogroup|noleaf|(?:ignore|noignore)_readdir_race))$/;
const VALUE_TEST =
  /^-(?:i?name|i?path|i?wholename|i?regex|i?lname|regextype|type|xtype|maxdepth|mindepth|size|[acm](?:time|min)|newer(?:[aBcm][aBcmt])?|anewer|cnewer|user|group|uid|gid|perm|links|inum|samefile|fstype|flags|printf|used)$/;

/** The index of the `;` or `+` that ends the command of an `-exec`. */
function commandEnd(args: readonly ReadWord[], from: number): number {
  return args.findIndex(
    ({ literal, text }, index) =>
      index >= from && literal && (text === ";" || text === "+"),
  );
}

const isOneWord = (word: ReadWord | undefined): boolean =>
  word !== undefined && !word.splits && !word.many;

/** Whether a command, whatever file names it is given, only reads. */
type RunsReader = (command: readonly ReadWord[]) => boolean;

/** The index after the command of an `-exec`, or -1. A word that is expanded
 *  could hold the `;` and more of the expression, so there must be none. */
function afterCommand(
  args: readonly ReadWord[],
  from: number,
  runs: RunsReader,
): number {
  const end = commandEnd(args, from);
  const command = args.slice(from, end);
  const isKnown = end !== -1 && command.every(({ literal }) => literal);
  return isKnown && runs(command) ? end + 1 : -1;
}

/** The index after the part of the expression that starts at `index`, or -1
 *  when that part can change something. */
function afterPart(
  args: readonly ReadWord[],
  index: number,
  variables: Variables,
  runs: RunsReader,
): number {
  const word = args[index] as ReadWord;
  if (!word.literal || !/^[-!(),]/.test(word.text))
    return variables.isOperand(word) ? index + 1 : -1;
  if (word.text === "-exec") return afterCommand(args, index + 1, runs);
  if (VALUE_TEST.test(word.text))
    return isOneWord(args[index + 1]) ? index + 2 : -1;
  return PLAIN_TEST.test(word.text) ? index + 1 : -1;
}

export function findReads(runs: RunsReader): ReadsOnly {
  return (args: readonly ReadWord[], variables: Variables): boolean => {
    const first = args.findIndex(
      ({ literal, text }) => !literal || !LEADING_OPTION.test(text),
    );
    let index = first === -1 ? args.length : first;
    while (index !== -1 && index < args.length)
      index = afterPart(args, index, variables, runs);
    return index !== -1;
  };
}
