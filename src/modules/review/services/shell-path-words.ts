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

/** Path-like words of a command or argument: those with a `/`, or starting
 *  with `~` or `$`. A `$(...)` substitution stays inside its word; one with
 *  no closing `)` runs to the end of the word. */
export function pathWords(text: string): string[] {
  const clean = text.replace(/['"\\]/g, "");
  const ends = substitutionEnds(clean);
  const words: string[] = [];
  let word = "";
  const flush = (): void => {
    if (word.includes("/") || /^[~$]/.test(word)) words.push(word);
    word = "";
  };
  for (let i = 0; i < clean.length; i++) {
    const char = clean[i] as string;
    if (char === "$" && clean[i + 1] === "(") {
      const end = ends.get(i) ?? wordEnd(clean, i + 1);
      word += clean.slice(i, end + 1);
      i = end;
    } else if (WORD_SPLIT.test(char)) flush();
    else word += char;
  }
  flush();
  return words;
}
