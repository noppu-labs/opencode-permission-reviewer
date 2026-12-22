// The directory each effective command and redirection of a parsed command runs in.

import { isAbsolute, resolve } from "node:path";
import {
  type CommandDirectory,
  type StartDirectory,
  trackCommandDirectories,
} from "../walk/command-directories.ts";
import { directorySegment } from "../walk/command-segments.ts";
import { mayMoveShell } from "../walk/directory-gate.ts";
import type { ParsedCommand, Redirection } from "./models/capability-types.ts";

const UNRESOLVED = "working directory is unresolved";
const TRUNCATED =
  "the analysis stopped short, so a command it did not reach may change the working directory";
const MOVED =
  "the command changes the working directory, and this command runs from no segment of its line";

export interface RunDirectories {
  /** Where effective command `index` runs. */
  effective(index: number): CommandDirectory;
  /** Where `redirection` of effective command `index` is opened. */
  effectiveRedirection(
    index: number,
    redirection: Redirection,
  ): CommandDirectory;
  /** Where `redirection` of `segmentRedirections[index]` is opened. */
  segmentRedirection(index: number, redirection: Redirection): CommandDirectory;
  /** Where a command or target with no segment of the command's line runs:
   *  the start directory when nothing anywhere may change directory. */
  readonly orphan: CommandDirectory;
}

export function runDirectories(
  parsed: ParsedCommand,
  start: StartDirectory,
): RunDirectories {
  const map = parsed.directories;
  const tracked = trackCommandDirectories(
    map?.directorySegments ?? [],
    start.directory,
  );
  const orphan = orphanDirectory(parsed, start);
  const at = (owner: number | undefined): CommandDirectory => {
    if (owner === undefined || owner < 0) return orphan;
    return tracked[owner] ?? { kind: "unknown", reason: UNRESOLVED };
  };
  const away = detachment(parsed);
  return {
    effective: (index: number) =>
      away(map?.effectiveSegments[index]) ?? at(map?.effectiveOwners[index]),
    effectiveRedirection: (index: number, redirection: Redirection) =>
      away(map?.effectiveSegments[index], redirection) ??
      at(map?.effectiveOwners[index]),
    segmentRedirection: (index: number, redirection: Redirection) =>
      away(index, redirection) ?? at(map?.segmentOwners[index]),
    orphan,
  };
}

/** Unknown for what walked segment `segment` runs away from its own
 *  directory; undefined for what runs in it, its own redirections among
 *  them. */
type Detachment = (
  segment: number | undefined,
  redirection?: Redirection,
) => CommandDirectory | undefined;

function detachment(parsed: ParsedCommand): Detachment {
  const own = new Map<number, ReadonlySet<Redirection>>();
  const ownOf = (segment: number): ReadonlySet<Redirection> => {
    let found = own.get(segment);
    if (found === undefined) {
      const count = parsed.directories?.segmentOwnRedirections[segment] ?? 0;
      found = new Set(parsed.segmentRedirections[segment]?.slice(0, count));
      own.set(segment, found);
    }
    return found;
  };
  return (segment: number | undefined, redirection?: Redirection) => {
    if (segment === undefined) return undefined;
    const reason = parsed.directories?.segmentDetached[segment];
    if (reason === undefined) return undefined;
    if (redirection !== undefined && ownOf(segment).has(redirection))
      return undefined;
    return { kind: "unknown", reason };
  };
}

// Every walked segment counts, those of heredoc bodies, ssh scripts and command strings among
// them, and a walk that stopped short may have missed one. A segment whose commands run away
// from its directory may feed a heredoc body to a shell there.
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
  const away = parsed.directories?.segmentDetached.find(
    (reason) => reason !== undefined,
  );
  if (away !== undefined) return { kind: "unknown", reason: away };
  return { kind: "certain", directory: resolve(directory) };
}
