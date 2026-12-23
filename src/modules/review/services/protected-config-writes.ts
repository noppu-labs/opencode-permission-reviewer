// The write targets of a bash command, named relative to the directory the command runs in, checked against the protected config.

import { isAbsolute, posix } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { collectWrites } from "../../analysis/capability/bash-analyzer.ts";
import type { RecordedWrite } from "../../analysis/capability/capability-facts.ts";
import { parseCommand } from "../../analysis/capability/command-parser.ts";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import { reviewedCommand } from "../../analysis/reviewed-command.ts";
import { directoryCandidates } from "../../analysis/walk/command-directories.ts";
import { statedShellWorkdir } from "../../evidence/files/shell-workdir.ts";
import { baseDirectories } from "./protected-config-bases.ts";
import { SESSION_LOADED_ENTRIES } from "./protected-config-entries.ts";
import {
  fullReach,
  newWork,
  reachFrom,
  realOf,
  type Work,
} from "./protected-config-plain-reach.ts";
import { patternReaches } from "./protected-config-reach.ts";

/** Words that are no file name: an option or fd target (`&1`), a drive path, `~user`, a word whose
 *  first component a variable or substitution sets, or an empty word. */
const NOT_A_PATH = /^(?:[&-]|[A-Za-z]:[\\/]|~[^/]|[^/]*[$`]|$)/;
const LEADING_STEPS = /^(?:\.\.?\/)+/;

/** A word of only brackets, or with unbalanced braces or brackets, is not a pattern. */
function unpaired(word: string): boolean {
  if (/^[{}()[\]]+$/.test(word)) return true;
  const count = (char: string): number => word.split(char).length - 1;
  return count("{") !== count("}") || count("[") !== count("]");
}

type CollectWrites = typeof collectWrites;

/** Whether a recorded target can reach one of `targets`. It is tried against each directory its
 *  command may run in. From an unknown directory, the target with leading `./` and `../`
 *  stripped is matched against `names`. An overflowed list counts as reaching. */
export function writesReach(
  writes: readonly RecordedWrite[],
  targets: readonly string[],
  names: readonly string[],
  overflow = false,
  work: Work = newWork(),
): boolean {
  if (overflow) return true;
  return writes.some(({ target, where }) => {
    if (NOT_A_PATH.test(target) || unpaired(target)) return false;
    const candidates = directoryCandidates(where);
    if (target.startsWith("/") || target.startsWith("~"))
      return fullReach(target, [], targets, work);
    if (candidates.length > 0)
      return reachFrom(target, candidates, targets, work);
    return namesEntry(target, names);
  });
}

function namesEntry(target: string, names: readonly string[]): boolean {
  const rest = posix.normalize(target).replace(LEADING_STEPS, "");
  if (rest === "" || rest === "." || rest === "..") return false;
  return names.some((name) => patternReaches(`/_/${rest}`, `/_/${name}`));
}

/** The directories a command may start in: each base, and its real path when that differs, since
 *  `..` and relative names go up the stated path in the shell but may go up the real one. */
function starts(bases: readonly string[], work: Work): (string | undefined)[] {
  if (bases.length === 0) return [undefined];
  return [...new Set(bases.flatMap((base) => [base, realOf(base, work)]))];
}

/** The directory the command starts in: the stated `workdir`, else the session directory, which is
 *  the first of `directories`. Every base when neither is a usable path. A V1 `workdir` that could
 *  not be read counts as none stated. */
function runBases(
  request: PermissionRequest,
  bases: readonly string[],
  [session]: readonly string[],
): readonly string[] {
  if (session === undefined || !isAbsolute(session)) return bases;
  const run = statedShellWorkdir(request, session);
  return run === undefined ? bases : [run];
}

/** Whether a write of a `bash` request reaches `targets`, named from the session directory or one
 *  a `cd`, `pushd` or subshell set. The files that git and patch commands name are tried only from
 *  where the command starts: a repository's own files are often named from its subdirectories, and
 *  the same `..` steps from the worktree root would leave the repository. An error, or more work than
 *  the budget, counts as reaching, so the request goes to the user. A truncated analysis is not
 *  routed here: `beforeReview` escalates it at its next gate. */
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
    const work: Work = newWork();
    const bases = baseDirectories(request, directories);
    const runs = new Set(starts(runBases(request, bases, directories), work));
    return [...new Set([...runs, ...starts(bases, work)])].some((start) => {
      const where = start ?? "/";
      const { writes, overflow } = collect(tree, where, where, {
        start: { directory: start },
        namedPaths: runs.has(start),
      });
      return writesReach(
        writes,
        targets,
        SESSION_LOADED_ENTRIES,
        overflow,
        work,
      );
    });
  } catch {
    return true;
  }
}
