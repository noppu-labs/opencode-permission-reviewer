// The write targets of a bash command, named relative to the directory the command runs in, checked against the protected config.

import { posix } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { collectWrites } from "../../analysis/capability/bash-analyzer.ts";
import type { RecordedWrite } from "../../analysis/capability/capability-facts.ts";
import { parseCommand } from "../../analysis/capability/command-parser.ts";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import { reviewedCommand } from "../../analysis/reviewed-command.ts";
import { directoryCandidates } from "../../analysis/walk/command-directories.ts";
import { baseDirectories } from "./protected-config-bases.ts";
import { SESSION_LOADED_ENTRIES } from "./protected-config-entries.ts";
import { patternReaches, reachesTarget } from "./protected-config-reach.ts";

/** A recorded word that is no file name for this check: an option or script
 *  word, a file-descriptor target, a drive path, `~user`, a word whose first
 *  component a variable or substitution sets, or nothing. */
const NOT_A_PATH = /^(?:[&-]|[A-Za-z]:[\\/]|~[^/]|[^/]*[$`]|$)/;
/** A word of only brackets, or with a brace or bracket that has no partner,
 *  is no pattern: it names nothing a protected entry could match. */
function unpaired(word: string): boolean {
  if (/^[{}()[\]]+$/.test(word)) return true;
  const count = (char: string): number => word.split(char).length - 1;
  return count("{") !== count("}") || count("[") !== count("]");
}

const LEADING_STEPS = /^(?:\.\.?\/)+/;

type CollectWrites = typeof collectWrites;

/** Whether a recorded write target can reach one of `targets`. A target is
 *  tried against each directory its command may run in. Where that directory
 *  is unknown, the target's leading name is matched against `names` instead,
 *  since it may land in any directory above. An overflowed list counts as
 *  reaching. */
export function writesReach(
  writes: readonly RecordedWrite[],
  targets: readonly string[],
  names: readonly string[],
  overflow = false,
): boolean {
  if (overflow) return true;
  return writes.some(({ target, where }) => {
    if (NOT_A_PATH.test(target) || unpaired(target)) return false;
    const candidates = directoryCandidates(where);
    if (target.startsWith("/") || target.startsWith("~"))
      return reachesTarget(target, [], targets);
    if (candidates.length > 0)
      return reachesTarget(target, candidates, targets);
    return namesEntry(target, names);
  });
}

function namesEntry(target: string, names: readonly string[]): boolean {
  const rest = posix.normalize(target).replace(LEADING_STEPS, "");
  if (rest === "" || rest === "." || rest === "..") return false;
  return names.some((name) => patternReaches(`/_/${rest}`, `/_/${name}`));
}

/** Whether a write target of a `bash` request, named relative to a directory
 *  an earlier `cd`, `pushd` or subshell set (or to the session directory),
 *  reaches `targets`. Any error counts as reaching: the request is then
 *  routed to the user. */
export function relativeWritesReach(
  request: PermissionRequest,
  targets: readonly string[],
  directories: readonly string[],
  parsed?: ParsedCommand,
  collect: CollectWrites = collectWrites,
): boolean {
  if (request.permission !== "bash") return false;
  try {
    const tree = parsed ?? parseCommand(reviewedCommand(request));
    const bases = baseDirectories(request, directories);
    return (bases.length === 0 ? [undefined] : bases).some((start) => {
      const where = start ?? "/";
      const { writes, overflow } = collect(tree, where, where, {
        start: { directory: start },
      });
      return writesReach(writes, targets, SESSION_LOADED_ENTRIES, overflow);
    });
  } catch {
    return true;
  }
}
