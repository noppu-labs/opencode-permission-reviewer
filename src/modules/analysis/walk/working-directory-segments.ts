// Shell command segments with the working directory tracked across cd chains and subshell groups,
// shared by the ssh, local-script, package-script and git evidence.

import type { StdinRedirection } from "../shell/shell-input-redirection.ts";
import {
  type CommandDirectory,
  trackCommandDirectories,
} from "./command-directories.ts";
import { directorySegments } from "./command-segments.ts";

export interface ShellCommandSegmentWithDirectory {
  tokens: string[];
  preceding?: string;
  /** Where the segment's own redirections take its stdin from. */
  stdinFrom?: StdinRedirection;
  directory?: string;
  directoryReason?: string;
}

// The single-directory view of `trackCommandDirectories`: a certain directory,
// or the reason there is none (candidates collapse to their reason).
export function shellCommandSegmentsWithDirectory(
  command: string,
  initialDirectory: string,
): ShellCommandSegmentWithDirectory[] {
  const segments = directorySegments(command);
  const directories = trackCommandDirectories(segments, initialDirectory);
  return segments.map(({ tokens, preceding, endedBy, stdinFrom }, index) => ({
    tokens,
    ...(preceding === undefined ? {} : { preceding }),
    ...(endedBy === undefined ? {} : { endedBy }),
    ...(stdinFrom === undefined ? {} : { stdinFrom }),
    ...directoryFields(directories[index]),
  }));
}

function directoryFields(
  where: CommandDirectory | undefined,
): { directory: string } | { directoryReason: string } {
  if (where === undefined)
    return { directoryReason: "working directory is unresolved" };
  return where.kind === "certain"
    ? { directory: where.directory }
    : { directoryReason: where.reason };
}
