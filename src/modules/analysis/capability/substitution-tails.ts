// The effective commands that carry on a word after a substitution the lexer split out of it.

import type { DirectorySegment } from "../walk/command-segments.ts";
import type { ParsedCommand } from "./models/capability-types.ts";

/** A word that ends where a substitution opens. */
const OPENS_SUBSTITUTION = /\$$/;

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
 *  after a substitution. In a `sh -c` string every effective command has the
 *  same owner, so every command after a word that opens a substitution counts
 *  as a tail, and a program path there is not read as a run. */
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

/** For each effective command of `parsed`, whether a process substitution
 *  (`<(…)`, `>(…)`) follows it, which the lexer drops from the command and
 *  splits the body out as the next command: `source <(cmd)` reads as `source`
 *  with no operand, then `cmd`. At the top level the command's segment ends
 *  at the `(`; in a command string the next command has the same owner. */
export function substitutionOperands(parsed: ParsedCommand): boolean[] {
  const map = parsed.directories;
  const segments = map?.directorySegments ?? [];
  return parsed.effective.map((_, index) => {
    const owner = map?.effectiveOwners[index] ?? -1;
    if (owner < 0) return false;
    const next = map?.effectiveOwners[index + 1];
    if (segments[owner]?.endedBy === "(")
      return segments[owner].tokens.length > 0 && next !== owner;
    return next === owner;
  });
}
