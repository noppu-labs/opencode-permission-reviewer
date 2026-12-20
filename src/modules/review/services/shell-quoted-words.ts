const BLANK = /\s/;

export const isPathWord = (word: string): boolean =>
  word.includes("/") || /^[~$]/.test(word);

interface Scan {
  word: string;
  blank: boolean;
  quote: string;
}

function append(scan: Scan, char: string): void {
  scan.blank ||= BLANK.test(char);
  scan.word += char;
}

/** Reads the character at `i` into `scan` and returns the next index. A
 *  backslash outside single quotes takes the next character as written, and
 *  a backslash-newline is dropped. */
function step(text: string, i: number, scan: Scan): number {
  const char = text[i] as string;
  if (scan.quote !== "" && char === scan.quote) scan.quote = "";
  else if (scan.quote === "" && (char === "'" || char === '"')) {
    scan.quote = char;
  } else if (char === "\\" && scan.quote !== "'" && i + 1 < text.length) {
    const next = text[i + 1] as string;
    if (next !== "\n") append(scan, next);
    return i + 2;
  } else append(scan, char);
  return i + 1;
}

/** Path words that hold a quoted or escaped blank, read as the shell reads
 *  them: the blank stays and the quotes and backslashes go. Words end at an
 *  unquoted character that `split` matches. */
export function quotedWords(text: string, split: RegExp): string[] {
  const words: string[] = [];
  const scan: Scan = { word: "", blank: false, quote: "" };
  const flush = (): void => {
    if (scan.blank && isPathWord(scan.word)) words.push(scan.word);
    scan.word = "";
    scan.blank = false;
  };
  let i = 0;
  while (i < text.length) {
    if (scan.quote === "" && split.test(text[i] as string)) {
      flush();
      i++;
    } else i = step(text, i, scan);
  }
  flush();
  return words;
}
