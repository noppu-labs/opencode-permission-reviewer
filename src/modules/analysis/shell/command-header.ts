// The header words before a command: keywords, `function NAME` and `coproc NAME <compound>`,
// read through accessors so token and plain-word callers share one set of rules.

import { elementAt } from "../../../utils/element-at.ts";
import { SHELL_KEYWORDS } from "./shell-lexer-tables.ts";

/** Keywords that start a header with a name word after them. */
const HEADER_KEYWORDS: ReadonlySet<string> = new Set(["function"]);

/** The words that start a compound command: after `coproc NAME`, bash reads
 *  NAME as the coprocess name only when one of these follows. */
export const COMPOUND_STARTS: ReadonlySet<string> = new Set([
  "{",
  "(",
  "((",
  "[[",
  "if",
  "while",
  "until",
  "for",
  "case",
  "select",
]);

/** A header word `commandHeader` skipped: a keyword, `function NAME` or
 *  `coproc` with the NAME bash reads only before a compound command. */
export interface HeaderWord {
  readonly keyword: string;
  readonly name?: string;
}

/** The words of one command, read through `wordAt`; `opensCompound` says
 *  whether the word at an index is a reserved compound start. */
export interface HeaderWords {
  readonly count: number;
  readonly wordAt: (index: number) => string;
  readonly opensCompound: (index: number) => boolean;
}

/** Skip keywords, `function NAME` and `coproc NAME <compound>` headers, in
 *  any order, from `start`, and return the index after them. A `coproc` not
 *  followed by a name and a compound command is skipped alone: the next word
 *  is then the command. */
export function headerEnd(
  words: HeaderWords,
  start: number,
  header?: HeaderWord[],
): number {
  let i = start;
  while (i < words.count) {
    const step = headerStep(words, i);
    if (step === undefined) break;
    header?.push(step.word);
    i = step.next;
  }
  return Math.min(i, words.count);
}

/** The header word at `i` and the index after it, if `i` starts one. */
function headerStep(
  words: HeaderWords,
  i: number,
): { word: HeaderWord; next: number } | undefined {
  const keyword = words.wordAt(i);
  if (HEADER_KEYWORDS.has(keyword)) {
    const name = i + 1 < words.count ? words.wordAt(i + 1) : undefined;
    return {
      word: name === undefined ? { keyword } : { keyword, name },
      next: i + 2,
    };
  }
  if (keyword === "coproc") {
    const nameEnd = coprocNameEnd(words, i);
    if (nameEnd === undefined) return { word: { keyword }, next: i + 1 };
    return { word: { keyword, name: words.wordAt(i + 1) }, next: nameEnd };
  }
  if (SHELL_KEYWORDS.has(keyword)) return { word: { keyword }, next: i + 1 };
  return undefined;
}

/** The index after NAME in `coproc NAME <compound>`: bash reads the word
 *  after `coproc` as a name only when a compound command follows it. */
function coprocNameEnd(words: HeaderWords, at: number): number | undefined {
  if (at + 2 >= words.count) return undefined;
  const name = words.wordAt(at + 1);
  if (SHELL_KEYWORDS.has(name) || COMPOUND_STARTS.has(name)) return undefined;
  return words.opensCompound(at + 2) ? at + 2 : undefined;
}

/** `commandStart`'s header rules over plain words, whose quoting is not
 *  visible, so every word counts as unquoted: the header words skipped from
 *  `start` and the index after them. Assignments are not skipped. */
export function commandHeader(
  words: readonly string[],
  start = 0,
): { header: HeaderWord[]; end: number } {
  const header: HeaderWord[] = [];
  const end = headerEnd(
    {
      count: words.length,
      wordAt: (index: number): string => elementAt(words, index, "words"),
      opensCompound: (index: number): boolean =>
        COMPOUND_STARTS.has(elementAt(words, index, "words")),
    },
    start,
    header,
  );
  return { header, end };
}
