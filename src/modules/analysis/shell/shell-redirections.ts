// Splits shell redirections (`2>log`, `cmd>out`, `<<<word`) away from command words.

import {
  type FoundOperator,
  redirectionsIn,
} from "./shell-redirection-operators.ts";
import {
  hasQuotedChar,
  indexSpans,
  type ShellToken,
  sliceIndexed,
  sliceToken,
} from "./shell-token.ts";

export interface ShellRedirection {
  operator: string;
  target: string;
  quoted: boolean;
  /** The depth of the command string that holds it; not set outside of one. */
  depth?: number;
}

/** The heredoc extractor inserts this inert marker after removing the body.
 *  It is evidence metadata, not another input redirection. */
const HEREDOC_MARKER = /^<HEREDOC:sha256:[a-f0-9]+>$/;

/** The operator of a heredoc redirection, with its descriptor if any. */
const HEREDOC_OPERATOR = /^[0-9]*<<-?$/;

/** Whether `redirection` is a heredoc (`<<`, `<<-`), not a here-string. */
export function isHeredoc(redirection: ShellRedirection): boolean {
  return HEREDOC_OPERATOR.test(redirection.operator);
}

interface RedirectionSplit {
  words: ShellToken[];
  redirections: ShellRedirection[];
  /** When given, the marker of each heredoc redirection by its index. */
  markers?: Map<number, string>;
}

/** The marker the extractor put right after a heredoc's delimiter belongs to
 *  that redirection, the last one pushed. */
function noteMarker(split: RedirectionSplit, marker: string): void {
  const index = split.redirections.length - 1;
  const last = split.redirections[index];
  if (split.markers === undefined || last === undefined) return;
  if (!isHeredoc(last) || split.markers.has(index)) return;
  split.markers.set(index, marker);
}

function pushRedirection(
  split: RedirectionSplit,
  operator: string,
  target: ShellToken,
): void {
  split.redirections.push({
    operator,
    target: target.value,
    quoted: hasQuotedChar(target),
  });
}

/** A word that is only an empty quote, as the lexer gives it. */
const EMPTY_WORD: ShellToken = { raw: "''", value: "", spans: [] };

/** Source text of an IO number: bare digits right before the operator. A quote
 *  or an escape among them makes a word (`"2">`, `2""3>`). A `\<newline>` does
 *  not in bash and dash; zsh reads a word there. The lexer drops `\<CR>` too. */
const IO_NUMBER = /^(?:[0-9]|\\[\r\n])+[&<>]/;

/** Source text of a word that starts with its operator. In `"">log` an empty
 *  quoted word comes first, and it leaves no character in the value. */
const STARTS_WITH_OPERATOR = /^[&<>]/;

/** Push the text before the token's first operator, at `found`, and return
 *  that operator. The text is the target of `pending`, the operator the last
 *  token ended with, when there is one. Otherwise it is a command word, except
 *  that an IO number (`2>`, `10>>`) joins the operator. */
function splitLeadingText(
  token: ShellToken,
  found: FoundOperator,
  split: RedirectionSplit,
  pending: string | undefined,
): string {
  if (found.index === 0 && STARTS_WITH_OPERATOR.test(token.raw))
    return found.operator;
  const text =
    found.index === 0 ? EMPTY_WORD : sliceToken(token, 0, found.index);
  if (pending !== undefined) pushRedirection(split, pending, text);
  else if (IO_NUMBER.test(token.raw) && !hasQuotedChar(text))
    return `${text.value}${found.operator}`;
  else split.words.push(text);
  return found.operator;
}

/** Split one word into its words and redirections at its `operators`. Returns
 *  the last operator when the word ends right after it, so the caller can take
 *  the next word as its target. */
function splitWordRedirections(
  token: ShellToken,
  operators: FoundOperator[],
  split: RedirectionSplit,
  pending: string | undefined,
): string | undefined {
  const spans = indexSpans(token);
  const slice = (start: number, end: number): ShellToken =>
    sliceIndexed(token, spans, start, end);
  let dangling: string | undefined;
  operators.forEach((found, position) => {
    const following = operators[position + 1];
    const operator =
      position === 0
        ? splitLeadingText(token, found, split, pending)
        : found.operator;
    const targetStart = found.index + found.operator.length;
    const end = following?.index ?? token.value.length;
    if (targetStart < end)
      pushRedirection(split, operator, slice(targetStart, end));
    else if (following === undefined) dangling = operator;
  });
  return dangling;
}

/** Push a word with no redirection as is, or as the target of `pending`, the
 *  operator the last token ended with; otherwise split it and return the
 *  operator left without a target at its end, if any. A `pending` operator
 *  right before another one has no target and is dropped. */
function splitWord(
  token: ShellToken,
  split: RedirectionSplit,
  pending: string | undefined,
): string | undefined {
  const operators = redirectionsIn(token);
  const isTarget = pending !== undefined && operators[0]?.index !== 0;
  // The marker is evidence metadata: it is neither a command word nor a
  // redirection, so it leaves the words and the redirection list alone. A
  // quoted word of that form right after an operator is that operator's target.
  if (!isTarget && HEREDOC_MARKER.test(token.value)) {
    noteMarker(split, token.value);
    return undefined;
  }
  if (operators.length === 0) {
    if (pending === undefined) split.words.push(token);
    else pushRedirection(split, pending, token);
    return undefined;
  }
  return splitWordRedirections(token, operators, split, pending);
}

/** Whether the word's text ends in an empty quote (`<<<''`, `>$""`): the
 *  lexer leaves an empty quoted span there under bash's reading. */
function endsInEmptyQuote(token: ShellToken): boolean {
  const last = token.spans?.at(-1);
  return last?.quoted === true && last.text === "";
}

/**
 * Split shell redirections away from command words. Shell accepts them before,
 * after, or glued to the executable and its arguments (`2>log cmd`,
 * `cmd>log`, `echo x>out`). Leaving those forms inside word tokens can hide the
 * real executable or make a redirection target look like an ordinary operand.
 */
export function normalizeShellRedirections(tokens: ShellToken[]): {
  tokens: ShellToken[];
  redirections: ShellRedirection[];
} {
  const split: RedirectionSplit = { words: [], redirections: [] };
  splitTokens(tokens, split);
  return { tokens: split.words, redirections: split.redirections };
}

/**
 * The heredoc marker of each redirection that `normalizeShellRedirections`
 * returns for `tokens`, by index: `undefined` for a redirection that is not
 * a heredoc, or whose heredoc left no marker. Empty when `tokens` hold no
 * marker, which costs one pass over them.
 */
export function heredocPlaceholders(
  tokens: readonly ShellToken[],
): (string | undefined)[] {
  if (!tokens.some((token) => HEREDOC_MARKER.test(token.value))) return [];
  const split: RedirectionSplit = {
    words: [],
    redirections: [],
    markers: new Map(),
  };
  splitTokens([...tokens], split);
  const { markers } = split;
  return split.redirections.map((_, index) => markers?.get(index));
}

function splitTokens(tokens: ShellToken[], split: RedirectionSplit): void {
  let pending: string | undefined;
  for (const token of tokens) {
    pending = splitWord(token, split, pending);
    if (pending === undefined || !endsInEmptyQuote(token)) continue;
    pushRedirection(split, pending, EMPTY_WORD);
    pending = undefined;
  }
}
