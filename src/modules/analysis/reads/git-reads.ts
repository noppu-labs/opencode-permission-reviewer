// The git commands that only print from the repository the command starts in.

import type { ReadsOnly } from "./tool-rules.ts";
import type { Variables } from "./variables.ts";
import type { ReadWord } from "./word-reading.ts";

const READERS = new Set([
  "blame",
  "cat-file",
  "diff",
  "for-each-ref",
  "grep",
  "log",
  "ls-files",
  "ls-tree",
  "merge-base",
  "rev-list",
  "rev-parse",
  "shortlog",
  "show",
  "status",
]);
/** These read no setting that names a program to run. */
const ANYWHERE = new Set(["merge-base", "rev-parse"]);
/** Commands that also change the repository, with the words that only list. */
const LISTINGS: ReadonlyMap<string, RegExp> = new Map([
  ["branch", /^(?:-a|-r|-vv?|--all|--list|--show-current|--format=.*)$/],
  ["remote", /^-v$/],
  ["stash", /^list$/],
  ["worktree", /^(?:list|--porcelain)$/],
]);
/** Listings that change something when the listing word is missing. */
const NEEDS_WORD = new Set(["stash", "worktree"]);
/** Options that name an output file or a program. Git also takes a long
 *  option cut short, so every long one that starts like them is left out. */
const WRITES_OR_RUNS = /^(?:-O|--(?:o=|ou|op|ext|tex|fil))/;
/** `git grep -O`, also behind other letters, opens a pager. */
const GREP_PAGER = /^-[A-Za-z]*O/;

/** Whether a listing command only lists. */
function lists(
  command: string,
  allowed: RegExp,
  words: readonly ReadWord[],
): boolean {
  if (words.length === 0) return !NEEDS_WORD.has(command);
  return words.every(({ literal, text }) => literal && allowed.test(text));
}

function isPlain(
  command: string,
  word: ReadWord,
  variables: Variables,
): boolean {
  if (!word.literal) return variables.isOperand(word);
  const pager = command === "grep" && GREP_PAGER.test(word.text);
  return !pager && !WRITES_OR_RUNS.test(word.text);
}

/** Whether `git` with these arguments only reads. `moved` is set when the
 *  command changes directory, so that the repository is not known. */
export function gitReads(moved: boolean): ReadsOnly {
  return (args: readonly ReadWord[], variables: Variables): boolean => {
    const quiet = args[0]?.literal && args[0].text === "--no-pager";
    const [first, ...words] = quiet ? args.slice(1) : args;
    if (first?.literal !== true) return false;
    const command = first.text;
    if (moved && !ANYWHERE.has(command)) return false;
    const listing = LISTINGS.get(command);
    if (listing !== undefined) return lists(command, listing, words);
    return (
      READERS.has(command) &&
      words.every((word) => isPlain(command, word, variables))
    );
  };
}
