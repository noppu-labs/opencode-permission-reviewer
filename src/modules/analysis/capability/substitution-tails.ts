// The effective commands that carry on a word after a substitution the lexer split out of it.

import type { DirectorySegment } from "../walk/command-segments.ts";
import type { ParsedCommand } from "./models/capability-types.ts";

/** A word that ends where a substitution opens (`$`, or the `<`/`>` of a process substitution). */
const OPENS_SUBSTITUTION = /[$<>]$/;

/** The indices of the main-line segments that continue a word after a
 *  substitution closes. In `cat $(dirname $0)/x.txt` the lexer reads `/x.txt`
 *  as a segment of its own, though it is the rest of an argument. A segment
 *  with words that ends at `(` opens a substitution. */
function substitutionTails(
  segments: readonly DirectorySegment[],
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

/** For each effective command of `parsed`, whether it is the rest of a word
 *  after a substitution. A command string is walked as one owner, so there the
 *  commands after a word that opens a substitution all count. */
export function afterSubstitution(parsed: ParsedCommand): boolean[] {
  const map = parsed.directories;
  const tails = substitutionTails(map?.directorySegments ?? []);
  const opened = new Set<number>();
  return parsed.effective.map((cmd, index) => {
    const owner = map?.effectiveOwners[index] ?? -1;
    const after = tails.has(owner) || opened.has(owner);
    if (owner >= 0 && OPENS_SUBSTITUTION.test(cmd.at(-1)?.value ?? ""))
      opened.add(owner);
    return after;
  });
}
