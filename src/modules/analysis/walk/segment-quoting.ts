// Facts about one lexed segment that only its raw text holds, read for the working-directory
// tracker: an expansion the lexer split, and a `~` the shell does not expand.

import { type ShellToken, tokenCharIsQuoted } from "../shell/shell-token.ts";

type Quote = "none" | "double" | "single" | "ansi";

/** The quoting an opener was written in: a closer only counts in the same quoting. */
type Opened = "none" | "double";

class ExpansionScan {
  private readonly braces: Opened[] = [];
  private backquote: Opened | undefined;
  private quote: Quote = "none";
  /** A closer written in other quoting than its opener: where bash closes it is unclear. */
  unclear = false;

  token(raw: string): void {
    this.quote = "none";
    for (let index = 0; index < raw.length; index += 1)
      index = this.char(raw, index);
  }

  // Outside single and ANSI-C quotes, which `char` hands to `quoted` first.
  private opened(): Opened {
    return this.quote === "double" ? "double" : "none";
  }

  get open(): boolean {
    return this.braces.length > 0 || this.backquote !== undefined;
  }

  // Reads the character at `index` and returns the index of the last one it consumed.
  private char(raw: string, index: number): number {
    if (this.quote === "single" || this.quote === "ansi")
      return this.quoted(raw, index);
    const c = raw[index];
    if (c === "\\") {
      this.literal(raw[index + 1]);
      return index + 1;
    }
    const quoteEnd = this.openOrCloseQuote(raw, index);
    if (quoteEnd !== undefined) return quoteEnd;
    if (raw.startsWith("${", index)) {
      this.braces.push(this.opened());
      return index + 1;
    }
    if (c === "}") this.closeBrace();
    else if (c === "`") this.toggleBackquote();
    return index;
  }

  // A quote that opens or closes here, outside single and ANSI-C quotes.
  private openOrCloseQuote(raw: string, index: number): number | undefined {
    const c = raw[index];
    if (c === '"') {
      this.quote = this.quote === "double" ? "none" : "double";
      return index;
    }
    if (this.quote !== "none") return undefined;
    if (c === "'") {
      this.quote = "single";
      return index;
    }
    if (!raw.startsWith("$'", index)) return undefined;
    this.quote = "ansi";
    return index + 1;
  }

  private quoted(raw: string, index: number): number {
    const c = raw[index];
    if (this.quote === "ansi" && c === "\\") {
      this.literal(raw[index + 1]);
      return index + 1;
    }
    if (c === "'") this.quote = "none";
    else this.literal(c);
    return index;
  }

  // A quoted or escaped `}` or backquote while an expansion is open.
  private literal(c: string | undefined): void {
    if (this.open && (c === "}" || c === "`")) this.unclear = true;
  }

  private closeBrace(): void {
    const top = this.braces.at(-1);
    if (top === undefined) return;
    if (top === this.quote) this.braces.pop();
    else this.unclear = true;
  }

  private toggleBackquote(): void {
    if (this.backquote === undefined) this.backquote = this.opened();
    else if (this.backquote === this.quote) this.backquote = undefined;
    else this.unclear = true;
  }
}

/** Whether a `${` or a backquote in the segment is not closed within it, or is closed in other
 *  quoting than it was opened in. The lexer does not read either as one word, so an operator in
 *  one ends the segment and the text after it is lexed as commands. */
export function splitsExpansion(tokens: readonly ShellToken[]): boolean {
  const scan = new ExpansionScan();
  for (const token of tokens) scan.token(token.raw);
  return scan.open || scan.unclear;
}

/** Whether a word starts with a `~` the shell does not expand: the `~`, or any character of the
 *  tilde prefix up to the first unquoted `/`, is quoted or escaped (`"~"`, `\~`, `~"/x"`). */
export function hasQuotedTilde(words: readonly ShellToken[]): boolean {
  return words.some(quotesTilde);
}

function quotesTilde(word: ShellToken): boolean {
  if (!word.value.startsWith("~")) return false;
  for (let index = 0; index < word.value.length; index += 1) {
    const quoted = tokenCharIsQuoted(word, index);
    if (quoted) return true;
    if (word.value[index] === "/") return false;
  }
  return false;
}
