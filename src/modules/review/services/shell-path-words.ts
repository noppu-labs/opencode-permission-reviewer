const WORD_SPLIT = /[\s;|&<>=()]/;
const WORD_END = /[\s;|&<>=]/;

/** The index of the `)` closing each `$(` that has one, found in one pass. */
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

/** Index of the last character of the word that holds `from`. */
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

function wordsAt(text: string, depth: number): string[] | undefined {
  const ends = substitutionEnds(text);
  const words: string[] = [];
  const bodies: string[] = [];
  let word = "";
  const flush = (): void => {
    if (word.includes("/") || /^[~$]/.test(word)) words.push(word);
    word = "";
  };
  for (let i = 0; i < text.length; i++) {
    const group = groupAt(text, i, ends);
    if (group) {
      word += text.slice(i, group.end + 1);
      bodies.push(group.body);
      i = group.end;
    } else if (WORD_SPLIT.test(text[i] as string)) flush();
    else word += text[i];
  }
  flush();
  return withBodies(words, bodies, depth);
}

function withBodies(
  words: string[],
  bodies: string[],
  depth: number,
): string[] | undefined {
  if (bodies.length > 0 && depth >= MAX_DEPTH) return undefined;
  for (const body of bodies) {
    const inner = wordsAt(body, depth + 1);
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

/** Path-like words of a command or argument: those with a `/`, or starting
 *  with `~` or `$`, after continued lines are joined. A `$(...)` or backtick
 *  substitution stays inside its word, and the path words of its body are
 *  added too, three levels deep. Undefined when substitutions nest deeper
 *  than that. */
export function pathWords(text: string): string[] | undefined {
  return wordsAt(joinContinuedLines(text).replace(/['"\\]/g, ""), 0);
}
