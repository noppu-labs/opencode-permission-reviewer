// The git commands that only print from the repository the command starts in.

import { GIT_READERS } from "./git-options.ts";
import type { ReadsOnly } from "./tool-rules.ts";
import type { Variables } from "./variables.ts";
import type { ReadWord } from "./word-reading.ts";

/** What `rev-parse` may be asked in a repository whose settings are not the
 *  session's: where it is and what `HEAD` is, which reads no object. */
const WHERE =
  /^(?:HEAD|-q|--(?:quiet|verify|short|abbrev-ref|show-toplevel|show-prefix|show-cdup|git-dir|git-common-dir|absolute-git-dir|is-inside-work-tree|is-inside-git-dir|is-bare-repository))$/;
/** Commands that also change the repository, with the words that only list. */
const LISTINGS: ReadonlyMap<string, RegExp> = new Map([
  ["branch", /^(?:-a|-r|-vv?|--all|--list|--show-current|--format=.*)$/],
  ["remote", /^-v$/],
  ["stash", /^list$/],
  ["worktree", /^(?:list|--porcelain)$/],
]);
/** Commands that do not just list when they have no further word: `git stash`
 *  stashes, `git worktree` fails. */
const NEEDS_WORD = new Set(["stash", "worktree"]);

/** A format or sort key for which git verifies a signature. It starts the
 *  program that its settings name for that. */
const VERIFIES = /%[-+ ]?G|%\(\*?signature|^--sort=-?\*?signature/;
const TAKES_FORMAT = /^--(?:format|sort)$/;

const areAll = (words: readonly ReadWord[], allowed: RegExp): boolean =>
  words.every(({ literal, text }) => literal && allowed.test(text));

/** Whether a word is such a format or sort key, or may be one that the text
 *  does not show. */
const mayVerify = (words: readonly ReadWord[]): boolean =>
  words.some(
    ({ literal, text }, index) =>
      VERIFIES.test(text) ||
      (TAKES_FORMAT.test(words[index - 1]?.text ?? "") &&
        (!literal || text.includes("signature"))),
  );

function lists(
  command: string,
  allowed: RegExp,
  words: readonly ReadWord[],
): boolean {
  if (words.length === 0) return !NEEDS_WORD.has(command);
  return areAll(words, allowed);
}

/** Whether `git` with these arguments only reads. `moved` is set when any word
 *  of the command is `cd`, `pushd` or `popd`, as the repository may then be
 *  another one. */
export function gitReads(moved: boolean): ReadsOnly {
  return (args: readonly ReadWord[], variables: Variables): boolean => {
    const quiet = args[0]?.literal && args[0].text === "--no-pager";
    const [first, ...words] = quiet ? args.slice(1) : args;
    if (first?.literal !== true) return false;
    const command = first.text;
    if (mayVerify(words)) return false;
    if (moved) return command === "rev-parse" && areAll(words, WHERE);
    const listing = LISTINGS.get(command);
    if (listing !== undefined) return lists(command, listing, words);
    return GIT_READERS.get(command)?.(words, variables) === true;
  };
}
