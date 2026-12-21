// The two places a shell command starts: the real path the providers read from, and the form the capability analysis compares.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { withTimeout } from "../../../utils/with-timeout.ts";
import type { StartDirectory } from "../../analysis/walk/command-directories.ts";
import {
  capabilityStartFor,
  startDirectoryFor,
  WORKDIR_LOOKUP_TIMEOUT_REASON,
} from "../../evidence/files/shell-workdir.ts";

export interface CommandStarts {
  /** Followed to its real path, for the providers and the verified script. */
  start: StartDirectory;
  /** The same place under the session roots as given, for the capability analysis. */
  capabilityStart: StartDirectory;
}

interface StartLookups {
  startDirectoryFor: typeof startDirectoryFor;
  capabilityStartFor: typeof capabilityStartFor;
}

const TIMED_OUT: StartDirectory = {
  directory: undefined,
  reason: WORKDIR_LOOKUP_TIMEOUT_REASON,
};

/**
 * Both lookups share one deadline of `boundMs`: the capability lookup gets what is left. One that
 * does not settle gives an unknown start (never the session directory), which the capability
 * analysis reads as a write that may land anywhere.
 */
export async function commandStarts(
  request: PermissionRequest,
  ctx: { directory: string; worktree: string },
  boundMs: number,
  lookups?: StartLookups,
): Promise<CommandStarts> {
  const lookup = lookups ?? { startDirectoryFor, capabilityStartFor };
  const deadline = performance.now() + boundMs;
  const start = await withTimeout(
    lookup.startDirectoryFor(request, ctx.directory),
    boundMs,
  ).catch((): StartDirectory => TIMED_OUT);
  const capabilityStart = await withTimeout(
    lookup.capabilityStartFor(start, ctx.directory, ctx.worktree),
    Math.max(0, deadline - performance.now()),
  ).catch((): StartDirectory => TIMED_OUT);
  return { start, capabilityStart };
}
