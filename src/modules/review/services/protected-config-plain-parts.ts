// Whether a command consists of nothing but plain parts, which bash, dash, zsh
// and ksh split into commands and words alike.

/** What a text in double quotes may hold: a variable, a `$` that starts none,
 *  and a backslash with the sign after it, but no substitution. A name is read
 *  to its end, or trying all its parts would take too long. */
const IN_DOUBLE_QUOTES: string = String.raw`[^"$\\\r\x60]|\\[^\r\n]|\$\w+(?!\w)|\$\{\w+\}|\$(?=[\s|/\\"])`;
/** Letters, digits, the signs of a path or an option, `*` and `?`, and quoted
 *  texts. */
const WORD: string = String.raw`(?:[\w./:=@%+,~*?\p{L}-]|'[^'\r]*'|"(?:${IN_DOUBLE_QUOTES})*")+`;
/** A redirection with its file, or the mark of a here-document. */
const REDIRECTION: string = String.raw`(?<=^|[\s;|&])(?:2>&1|(?:2?>>?|<)[ \t]*${WORD}|<<-?\w+ <HEREDOC:sha256:[a-f0-9]{12}>)`;
const PART = new RegExp(
  String.raw`[ \t\n]+|(?:${REDIRECTION}|${WORD})(?=[\s;|&]|$)|&&(?!&)|\|\|?(?![|&])|;(?![;|&])`,
  "uy",
);

/** Whether `text`, a command with a mark in place of each here-document, is
 *  made of plain parts from its start to its end. */
export function hasPlainParts(text: string): boolean {
  PART.lastIndex = 0;
  while (PART.lastIndex < text.length) if (!PART.test(text)) return false;
  return true;
}
