// Finds text that shells read in different ways, or in another way than the project's lexer does.

/** Any here-document or here-string, and the lexer's own mark for one. */
const HERE_TEXT = /<<|HEREDOC:/;
/** Control characters and blanks other than space, tab and line break. */
const ODD_BLANK = /[^\S \t\n]|\p{Cc}(?<![\t\n])/u;
/** A joined line in the middle of a word or an expansion. */
const JOIN_IN_WORD = /(?:^|[^ \t])\\\n/;
/** `#` that is part of a word in one reading and a comment in the other. */
const UNCLEAR_COMMENT = /[)`}(&|<>;\\]#/;
/** Characters that a comment may not have next to a `$(…)`. bash 3.2 counts a
 *  quote, a backtick or a `(` there, and a backslash at the end takes the next
 *  line into the comment. `)` goes with `(`. */
const COUNTED = /['"`()\\]/;
/** `{name}>` puts the number of a new descriptor in a variable. */
const DESCRIPTOR_VARIABLE = /\{[^\s{}]*\}[<>]/;
/** `<1-9>` and `<->`: a number pattern in zsh, two redirections in bash. */
const NUMBER_PATTERN = /<\d*-\d*>/;
/** Text glued to `<&-` or `>&-`. bash takes it for the next word. */
const GLUED_TO_CLOSE = /[<>]&-(?![\s;|&<>)]|$)/;

function commentsWithQuotes(text: string): boolean {
  return text.split("\n").some((line) => {
    const start = line.search(/(?:^|\s)#/);
    return start !== -1 && COUNTED.test(line.slice(start));
  });
}

/** Whether `text` has none of the forms above. Quotes are not looked at, so
 *  such a form inside quotes counts as well. */
export function hasPlainForms(text: string): boolean {
  if (HERE_TEXT.test(text) || ODD_BLANK.test(text)) return false;
  if (JOIN_IN_WORD.test(text) || UNCLEAR_COMMENT.test(text)) return false;
  if (DESCRIPTOR_VARIABLE.test(text) || NUMBER_PATTERN.test(text)) return false;
  if (GLUED_TO_CLOSE.test(text)) return false;
  // A backslash between backticks is read twice.
  if (text.includes("`") && text.includes("\\")) return false;
  return !(text.includes("(") && commentsWithQuotes(text));
}
