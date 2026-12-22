// Which segments of a line carry on a word after a substitution the lexer split out of it.

import { normalizeShellRedirections } from "../shell/shell-redirections.ts";
import { isSubstitutionSegment } from "../shell/shell-substitution-lex.ts";
import type { ShellSegment } from "../shell/shell-token.ts";

interface LineSegment {
  /** The segment's words, without its redirections. */
  tokens: readonly unknown[];
  preceding?: string | undefined;
  endedBy?: string | undefined;
}

/** The indices of the segments that continue a word after a substitution
 *  closes. In `cat $(dirname $0)/x.txt` the lexer reads `/x.txt` as a segment
 *  of its own, though it is the rest of an argument. A segment with words
 *  that ends at `(` opens a substitution. The segments lexed from a
 *  substitution's body must be left out, or be the only ones. */
export function substitutionTails(
  segments: readonly LineSegment[],
): ReadonlySet<number> {
  const tails = new Set<number>();
  const open: boolean[] = [];
  let closedSubstitution = false;
  segments.forEach((segment, index) => {
    if (
      segment.tokens.length > 0 &&
      segment.preceding === ")" &&
      closedSubstitution
    )
      tails.add(index);
    if (segment.endedBy === "(") open.push(segment.tokens.length > 0);
    else if (segment.endedBy === ")") closedSubstitution = open.pop() === true;
  });
  return tails;
}

/** The segments of one lexed line that continue a word after a substitution.
 *  Those lexed from the bodies of substitutions follow the segment that holds
 *  them, so they are read apart from the line's own. */
export function continuedSegments(
  segments: readonly ShellSegment[],
): ReadonlySet<ShellSegment> {
  const line = segments.filter((segment) => !isSubstitutionSegment(segment));
  const bodies = segments.filter(isSubstitutionSegment);
  return new Set([...tailsAmong(line), ...tailsAmong(bodies)]);
}

function tailsAmong(segments: readonly ShellSegment[]): ShellSegment[] {
  const tails = substitutionTails(
    segments.map((segment) => ({
      tokens: normalizeShellRedirections(segment.tokens).tokens,
      preceding: segment.precededBy,
      endedBy: segment.endedBy,
    })),
  );
  return segments.filter((_, index) => tails.has(index));
}
