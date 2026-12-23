// Which segments of a line carry on a word after a substitution the lexer split out of it.

import {
  heredocPlaceholders,
  isHeredoc,
  normalizeShellRedirections,
} from "../shell/shell-redirections.ts";
import { substitutionBodyOf } from "../shell/shell-substitution-lex.ts";
import type { ShellSegment } from "../shell/shell-token.ts";

interface LineSegment {
  /** The segment's words, without its redirections. */
  tokens: readonly unknown[];
  preceding?: string | undefined;
  endedBy?: string | undefined;
  /** The segment holds redirections and no words. When false, a segment with
   *  no words opens a group. */
  onlyRedirections: boolean;
}

/** What a `(` opens. Any `(` after a word is read as a substitution
 *  (`"word"`), also in `f()` and `case a in (a)`. `"target"` is one in the
 *  target of a redirection before any word. */
type Opened = "word" | "target" | "group";

/** What the `(` that ends `segment` opens, where `closed` is what the last
 *  `)` closed. A redirection right after a `)` belongs to the command the
 *  `)` is in, unless that `)` closed nothing, as in a `case` pattern `a)`.
 *  The `)` of a pattern `(a)`, or of `a)` inside a group, is read as the end of
 *  a substitution or group. */
function openedBy(segment: LineSegment, closed: Opened | undefined): Opened {
  if (segment.tokens.length > 0) return "word";
  if (!segment.onlyRedirections) return "group";
  const carriesOn = closed === "word" || closed === "group";
  return segment.preceding === ")" && carriesOn ? "word" : "target";
}

/** The indices of the segments that continue a word after a substitution
 *  closes. In `cat $(dirname $0)/x.txt` the lexer reads `/x.txt` as a segment
 *  of its own, though it is the rest of an argument. `segments` are those of
 *  one text, without the ones lexed from the substitutions in its words. */
export function substitutionTails(
  segments: readonly LineSegment[],
): ReadonlySet<number> {
  const tails = new Set<number>();
  const open: Opened[] = [];
  let closed: Opened | undefined;
  segments.forEach((segment, index) => {
    if (
      segment.tokens.length > 0 &&
      segment.preceding === ")" &&
      closed === "word"
    )
      tails.add(index);
    if (segment.endedBy === "(") open.push(openedBy(segment, closed));
    else if (segment.endedBy === ")") closed = open.pop();
  });
  return tails;
}

/** The segments of one lexed line that continue a word after a substitution.
 *  The line's own segments and those of each substitution body are texts of
 *  their own, so their parentheses are matched apart. */
export function continuedSegments(
  segments: readonly ShellSegment[],
): ReadonlySet<ShellSegment> {
  const texts = new Map<object | undefined, ShellSegment[]>();
  for (const segment of segments) {
    const body = substitutionBodyOf(segment);
    const text = texts.get(body);
    if (text === undefined) texts.set(body, [segment]);
    else text.push(segment);
  }
  return new Set([...texts.values()].flatMap(tailsAmong));
}

function tailsAmong(segments: readonly ShellSegment[]): ShellSegment[] {
  const tails = substitutionTails(
    segments.map((segment) => {
      const { tokens } = normalizeShellRedirections(segment.tokens);
      return {
        tokens,
        preceding: segment.precededBy,
        endedBy: segment.endedBy,
        onlyRedirections: tokens.length === 0 && segment.tokens.length > 0,
      };
    }),
  );
  return segments.filter((_, index) => tails.has(index));
}

/** The segments of a command string that come after the first one with a
 *  heredoc whose body lines are among them. The substitutions in that
 *  segment's own words follow it directly and are not after the heredoc,
 *  up to one that has a heredoc of its own. */
export function segmentsAfterHeredoc(
  segments: readonly ShellSegment[],
): readonly ShellSegment[] {
  const first = segments.findIndex(hasInlineHeredoc);
  const heredoc = segments[first];
  if (heredoc === undefined) return [];
  const own = substitutionBodyOf(heredoc);
  const after = segments.slice(first + 1);
  const start = after.findIndex((segment) => {
    const body = substitutionBodyOf(segment);
    return body === undefined || body === own || hasInlineHeredoc(segment);
  });
  return start < 0 ? [] : after.slice(start);
}

/** Whether `segment` has a heredoc with no placeholder. One in a
 *  double-quoted substitution has it: its body is taken out before lexing. */
function hasInlineHeredoc({ tokens }: ShellSegment): boolean {
  const { redirections } = normalizeShellRedirections(tokens);
  if (!redirections.some(isHeredoc)) return false;
  const placeholders = heredocPlaceholders(tokens);
  return redirections.some(
    (redirection, index) =>
      isHeredoc(redirection) && placeholders[index] === undefined,
  );
}
