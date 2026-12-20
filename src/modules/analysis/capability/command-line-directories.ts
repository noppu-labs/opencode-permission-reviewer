// Which segment of the command's own line each walked part and effective command runs from.

import { isSubstitutionSegment } from "../shell/shell-substitution-lex.ts";
import type { ShellSegment } from "../shell/shell-token.ts";
import {
  type DirectorySegment,
  directorySegment,
} from "../walk/command-segments.ts";
import { mayMoveShell } from "../walk/directory-gate.ts";
import type { Walked } from "./command-walk.ts";

export interface LineDirectories {
  directorySegments: DirectorySegment[];
  effectiveOwners: number[];
  segmentOwners: number[];
}

/** `line` holds the segments of the command's own line, which `walked`
 *  walked first, one part each. The segments a command substitution's body
 *  added are left out of the tracker's segments: they run in a subshell,
 *  from the segment that holds the substitution, unless one of the
 *  substitutions that segment holds may change directory, when they run from
 *  none. A part walked after the line (a heredoc body's commands, an ssh's
 *  script) runs from none, `-1`. */
export function lineDirectories(
  line: readonly ShellSegment[],
  walked: Walked,
): LineDirectories {
  const directorySegments: DirectorySegment[] = [];
  const partOwners: number[] = [];
  let index = 0;
  while (index < line.length) {
    const segment = line[index];
    if (segment === undefined) break;
    if (isSubstitutionSegment(segment)) {
      const run = substitutionRun(line, index);
      const owner = mayMoveShell(run) ? -1 : directorySegments.length - 1;
      for (const _ of run) partOwners.push(owner);
      index += run.length;
    } else {
      // The line was lexed with its heredoc bodies taken out, so no body line follows as a
      // segment of its own.
      directorySegments.push({ ...directorySegment(segment), heredoc: false });
      partOwners.push(directorySegments.length - 1);
      index += 1;
    }
  }
  const ownerOf = (part: number): number => partOwners[part] ?? -1;
  return {
    directorySegments,
    effectiveOwners: walked.owners.map(ownerOf),
    segmentOwners: walked.parts.map((_, part) => ownerOf(part)),
  };
}

/** The substitution segments from `from` on, up to the next segment of the
 *  line itself. */
function substitutionRun(
  line: readonly ShellSegment[],
  from: number,
): DirectorySegment[] {
  const run: DirectorySegment[] = [];
  for (const segment of line.slice(from)) {
    if (!isSubstitutionSegment(segment)) break;
    run.push(directorySegment(segment));
  }
  return run;
}
