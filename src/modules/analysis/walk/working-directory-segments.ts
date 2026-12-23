// Shell command segments with the working directory tracked across cd chains and subshell groups,
// shared by the ssh, local-script, package-script and git evidence.

import {
  type CommandDirectory,
  trackCommandDirectories,
} from "./command-directories.ts";
import {
  type DirectorySegment,
  directorySegments,
} from "./command-segments.ts";

export type LocatedFields = Pick<
  DirectorySegment,
  "tokens" | "preceding" | "endedBy" | "stdinFrom" | "words"
>;

type SegmentDirectory =
  | { directory: string; directoryReason?: never }
  | { directory?: never; directoryReason: string };

export type ShellCommandSegmentWithDirectory = LocatedFields & SegmentDirectory;

export function locatedFields({
  tokens,
  preceding,
  endedBy,
  stdinFrom,
  words,
}: DirectorySegment): LocatedFields {
  return {
    tokens,
    ...(preceding === undefined ? {} : { preceding }),
    ...(endedBy === undefined ? {} : { endedBy }),
    ...(stdinFrom === undefined ? {} : { stdinFrom }),
    ...(words === undefined ? {} : { words }),
  };
}

// The single-directory view of `trackCommandDirectories`: a certain directory,
// or the reason there is none (candidates collapse to their reason).
export function shellCommandSegmentsWithDirectory(
  command: string,
  initialDirectory: string,
): ShellCommandSegmentWithDirectory[] {
  const segments = directorySegments(command);
  const directories = trackCommandDirectories(segments, initialDirectory);
  return segments.map((segment, index) => ({
    ...locatedFields(segment),
    ...directoryFields(directories[index]),
  }));
}

function directoryFields(
  where: CommandDirectory | undefined,
): SegmentDirectory {
  if (where === undefined)
    return { directoryReason: "working directory is unresolved" };
  return where.kind === "certain"
    ? { directory: where.directory }
    : { directoryReason: where.reason };
}
