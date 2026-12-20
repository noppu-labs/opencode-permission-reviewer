import { isPathWord, quotedWords } from "./shell-quoted-words.ts";

const WORD_SPLIT = /[\s;|&<>=()]/;
const WORD_END = /[\s;|&<>=]/;

function substitutionEnds(text: string): Map<number, number> {
  const ends = new Map<number, number>();
  const open: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "$" && text[i + 1] === "(") {
      open.push(i);
      i++;
    } else if (text[i] === ")" && open.length > 0) {
      ends.set(open.pop() as number, i);
    }
  }
  return ends;
}

function wordEnd(text: string, from: number): number {
  let end = from;
  while (end + 1 < text.length && !WORD_END.test(text[end + 1] as string)) {
    end++;
  }
  return end;
}

const MAX_DEPTH = 3;

interface Group {
  end: number;
  body: string;
}

/** The `$(...)` or backtick group that opens at `i`, if one does. A `$(`
 *  with no closing `)` runs to the end of the word; a backtick with no
 *  closing one is an ordinary character. */
function groupAt(
  text: string,
  i: number,
  ends: Map<number, number>,
): Group | undefined {
  if (text[i] === "$" && text[i + 1] === "(") {
    const close = ends.get(i);
    if (close !== undefined)
      return { end: close, body: text.slice(i + 2, close) };
    const end = wordEnd(text, i + 1);
    return { end, body: text.slice(i + 2, end + 1) };
  }
  if (text[i] !== "`") return undefined;
  const close = text.indexOf("`", i + 1);
  return close === -1
    ? undefined
    : { end: close, body: text.slice(i + 1, close) };
}

/** The count of open groups after `char` when it stays in the word as part
 *  of a zsh or extglob `(a|b)` group, which opens only inside a word, or -1
 *  when it does not. */
function inGlobGroup(char: string, word: string, open: number): number {
  if (char === "(" && word !== "") return open + 1;
  if (char === ")" && open > 0) return open - 1;
  if (char === "|" && open > 0) return open;
  return -1;
}

function wordsAt(
  text: string,
  depth: number,
  globGroups: boolean,
): string[] | undefined {
  const ends = substitutionEnds(text);
  const words: string[] = [];
  const bodies: string[] = [];
  let word = "";
  let open = 0;
  const flush = (): void => {
    if (isPathWord(word)) words.push(word);
    word = "";
    open = 0;
  };
  let i = 0;
  while (i < text.length) {
    const char = text[i] as string;
    const group = groupAt(text, i, ends);
    const kept = globGroups ? inGlobGroup(char, word, open) : -1;
    if (group) {
      word += text.slice(i, group.end + 1);
      bodies.push(group.body);
      i = group.end;
    } else if (kept !== -1) {
      word += char;
      open = kept;
    } else if (WORD_SPLIT.test(char)) flush();
    else word += char;
    i++;
  }
  flush();
  return withBodies(words, bodies, depth, globGroups);
}

function withBodies(
  words: string[],
  bodies: string[],
  depth: number,
  globGroups: boolean,
): string[] | undefined {
  if (bodies.length > 0 && depth >= MAX_DEPTH) return undefined;
  for (const body of bodies) {
    const inner = wordsAt(body, depth + 1, globGroups);
    if (inner === undefined) return undefined;
    for (const word of inner) words.push(word);
  }
  return words;
}

/** The text with each backslash-newline pair removed, as the shell reads a
 *  continued line. */
export function joinContinuedLines(text: string): string {
  return text.replace(/\\\r?\n/g, "");
}

/** The pieces of a word between `:` separators, as in a mount or search
 *  path argument, that hold a `/`. A word with a substitution is not cut. */
function listPieces(word: string): string[] {
  if (!word.includes(":") || /\$\(|`/.test(word)) return [];
  return word.split(":").filter((piece) => piece.includes("/"));
}

/** Path-like words of a command or argument: those with a `/`, or starting
 *  with `~` or `$`. A `$(...)` or backtick substitution stays inside its
 *  word, and the path words of its body are added too, three levels deep.
 *  Each word is also read with any `(a|b)` glob group kept whole, with a
 *  quoted blank kept, and split at `:`; these readings only add words.
 *  Undefined when substitutions nest deeper than three levels. */
export function pathWords(text: string): string[] | undefined {
  const plain = text.replace(/['"\\]/g, "");
  const split = wordsAt(plain, 0, false);
  const grouped = wordsAt(plain, 0, true);
  if (split === undefined || grouped === undefined) return undefined;
  const seen = new Set(split);
  const added = [...grouped, ...quotedWords(text, WORD_SPLIT)];
  const extra = [...added, ...[...split, ...added].flatMap(listPieces)];
  return [...split, ...new Set(extra.filter((word) => !seen.has(word)))];
}
