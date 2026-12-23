// Which words among the arguments of an ssh are expansions, or parts of one that the lexer split.

/** A word that starts with `$` and has no `@`, or one that ends at the `$` of a
 *  substitution. `$U@host` is a destination. */
export const EXPANSION = /^\$[^@]*$|\$$/;

/** Whether an expansion in `word` may go on in the next words, which are then
 *  no options. Quotes and escapes are gone from the words, so where it ends
 *  is not known: a bracket that seems to close it may be a quoted one. Only
 *  `$NAME` and `${NAME}` are sure to be whole. */
export function mayBeSplit(word: string): boolean {
  return /`|\$[[(]|\$\{(?!\w+\})/.test(word);
}

/** Whether `word` ends an expansion that an earlier word started: it has an odd
 *  number of backticks, or a `}` with no `{` before it. The start may be in the
 *  target of a redirection (`2> `mktemp -t x``) or in the remote command. */
export function endsExpansion(word: string): boolean {
  return word.split("`").length % 2 === 0 || /^[^{]*\}/.test(word);
}
