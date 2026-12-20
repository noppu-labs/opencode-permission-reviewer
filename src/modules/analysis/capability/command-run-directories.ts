// The directory each effective command and redirection of a parsed command runs in.

import { isAbsolute, resolve } from "node:path";
import {
  type CommandDirectory,
  type StartDirectory,
  trackCommandDirectories,
} from "../walk/command-directories.ts";
import { directorySegment } from "../walk/command-segments.ts";
import { mayMoveShell } from "../walk/directory-gate.ts";
import type { ParsedCommand } from "./models/capability-types.ts";

const UNRESOLVED = "working directory is unresolved";
const TRUNCATED =
  "the analysis stopped short, so a command it did not reach may change the working directory";
const MOVED =
  "the command changes the working directory, and this command runs from no segment of its line";

export interface RunDirectories {
  /** Where effective command `index` runs. */
  effective(index: number): CommandDirectory;
  /** Where the segment that carries `segmentRedirections[index]` runs. */
  segment(index: number): CommandDirectory;
  /** Where a command or target with no segment of the command's line runs:
   *  the start directory when nothing anywhere may change directory. */
  readonly orphan: CommandDirectory;
}

export function runDirectories(
  parsed: ParsedCommand,
  start: StartDirectory,
): RunDirectories {
  const tracked = trackCommandDirectories(
    parsed.directorySegments ?? [],
    start.directory,
  );
  const orphan = orphanDirectory(parsed, start);
  const at = (owner: number | undefined): CommandDirectory => {
    if (owner === undefined || owner < 0) return orphan;
    return tracked[owner] ?? { kind: "unknown", reason: UNRESOLVED };
  };
  return {
    effective: (index: number) => at(parsed.effectiveOwners?.[index]),
    segment: (index: number) => at(parsed.segmentOwners?.[index]),
    orphan,
  };
}

// Every walked segment counts, those of heredoc bodies, ssh scripts and command strings among
// them, and a walk that stopped short may have missed one.
function orphanDirectory(
  parsed: ParsedCommand,
  start: StartDirectory,
): CommandDirectory {
  const { directory } = start;
  if (directory === undefined || !isAbsolute(directory))
    return { kind: "unknown", reason: start.reason ?? UNRESOLVED };
  if (parsed.analysisTruncated) return { kind: "unknown", reason: TRUNCATED };
  if (mayMoveShell(parsed.segments.map(directorySegment)))
    return { kind: "unknown", reason: MOVED };
  return { kind: "certain", directory: resolve(directory) };
}
