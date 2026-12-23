// The effective commands that carry on a word after a substitution the lexer split out of it.

import { elementAt } from "../../../utils/element-at.ts";
import { substitutionTails } from "../walk/substitution-tail-segments.ts";
import type { ParsedCommand } from "./models/capability-types.ts";

/** A word that ends where a substitution opens. */
const OPENS_SUBSTITUTION = /\$$/;

/** For each effective command of `parsed`, whether it is the rest of a word
 *  after a substitution. The commands of a `sh -c` string all have the same
 *  owner, so there a command after one that opens a substitution is a tail
 *  unless the walk of the string found that it is not, which it cannot tell
 *  after a heredoc. */
export function afterSubstitution(parsed: ParsedCommand): boolean[] {
  const map = parsed.directories;
  const tails = substitutionTails(
    (map?.directorySegments ?? []).map((segment) => ({
      ...segment,
      onlyRedirections: false,
    })),
  );
  const opened = new Set<number>();
  return parsed.effective.map((cmd, index) => {
    const owner = map?.effectiveOwners[index] ?? -1;
    const after =
      tails.has(owner) ||
      (opened.has(owner) && elementAt(parsed.tails, index, "parsed.tails"));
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
