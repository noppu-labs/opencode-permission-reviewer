// Shell command segments for the evidence providers, located from the directory the command starts in.

import { pickRedirectedStdin } from "../../analysis/shell/shell-input-redirection.ts";
import type { StartDirectory } from "../../analysis/walk/command-directories.ts";
import { directorySegments } from "../../analysis/walk/command-segments.ts";
import {
  type ShellCommandSegmentWithDirectory,
  shellCommandSegmentsWithDirectory,
} from "../../analysis/walk/working-directory-segments.ts";

/**
 * With a start directory, exactly `shellCommandSegmentsWithDirectory`. Without one nothing can be
 * located, so every segment carries the reason and no directory (the unlocated case each provider
 * handles). Segments come from `directorySegments`, never `commandSegments`, which drops the
 * flags the directory tracker reads.
 */
export function startSegments(
  command: string,
  start: StartDirectory,
): ShellCommandSegmentWithDirectory[] {
  if (start.directory !== undefined)
    return shellCommandSegmentsWithDirectory(command, start.directory);
  return directorySegments(command).map(
    ({ tokens, preceding, endedBy, ...segment }) => ({
      tokens,
      ...(preceding === undefined ? {} : { preceding }),
      ...(endedBy === undefined ? {} : { endedBy }),
      ...pickRedirectedStdin(segment),
      directoryReason: start.reason ?? "working directory is unresolved",
    }),
  );
}
