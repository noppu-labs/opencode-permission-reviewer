// Which segments are parts of one command, which the lexer ends at each parenthesis of a substitution.

import { COMPOUND_STARTS } from "../shell/command-header.ts";
import type { CommandSegment } from "../walk/command-segments.ts";

/** The indexes of the segments of each command, in order. A substitution in a
 *  command is a command of its own. */
export function commandParts(
  segments: readonly CommandSegment[],
): [number, ...number[]][] {
  const next = continuations(segments);
  const continued = new Set(next.values());
  const commands: [number, ...number[]][] = [];
  for (const start of segments.keys()) {
    if (continued.has(start)) continue;
    const parts: [number, ...number[]] = [start];
    for (let at = next.get(start); at !== undefined; at = next.get(at))
      parts.push(at);
    commands.push(parts);
  }
  return commands;
}

/** For each segment that ends in a substitution, the segment after it that
 *  goes on with the same command. In `f() { ssh h; }` and `case x in (a) ssh h`
 *  a new command starts there. */
function continuations(
  segments: readonly CommandSegment[],
): Map<number, number> {
  const next = new Map<number, number>();
  const open: number[] = [];
  for (const [index, { endedBy }] of segments.entries()) {
    if (endedBy === "(") open.push(index);
    if (endedBy !== ")") continue;
    const start = open.pop();
    const after = segments[index + 1];
    if (
      start !== undefined &&
      after?.preceding === ")" &&
      !COMPOUND_STARTS.has(after.tokens[0] ?? "") &&
      segments[start]?.tokens[0] !== "case"
    )
      next.set(start, index + 1);
  }
  return next;
}
