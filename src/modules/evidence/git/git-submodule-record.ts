// Submodule record: the submodules in the index, whose worktrees git evidence does not inspect.

import { boundedList } from "./git-command-plan.ts";
import { runGit } from "./git-run.ts";

type GitRun = Awaited<ReturnType<typeof runGit>>;

const GITLINK_MODE = "160000";
// A listing can name every indexed file, so it gets a larger output cap.
const INDEX_LISTING_MAX_BUFFER = 16 * 1024 * 1024;

// Reads the index only: no worktree access and no conversion filters.
function indexListing(
  directory: string,
  args: string[],
  neutralization: string[],
): Promise<GitRun> {
  return runGit(
    directory,
    ["ls-files", "--stage", "-z", ...args],
    neutralization,
    {
      maxBuffer: INDEX_LISTING_MAX_BUFFER,
    },
  );
}

function gitlinkPaths(listing: string): string[] {
  const paths = new Set<string>();
  for (const entry of listing.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab !== -1 && entry.startsWith(`${GITLINK_MODE} `))
      paths.add(entry.slice(tab + 1));
  }
  return [...paths];
}

export async function submoduleRecord(
  repositoryRoot: string,
  gitDirectory: string,
  affectedTargets: string[],
  neutralization: string[],
): Promise<Record<string, unknown>> {
  // Listed from the root with no pathspec, so it covers the whole repository
  // whatever directory the command runs in and whatever pathspec settings the
  // environment carries.
  const listing = await indexListing(repositoryRoot, [], neutralization);
  if (!listing.ok)
    return { submodulesNotInspected: `<unavailable: ${listing.reason}>` };
  const paths = gitlinkPaths(listing.stdout);
  if (paths.length === 0) return {};
  return {
    ...(await affectedSubmoduleRecord(
      gitDirectory,
      affectedTargets,
      neutralization,
    )),
    submodulesNotInspected: boundedList(paths),
  };
}

// The target diff cannot show what a submodule's worktree would lose, so the
// submodules the targets cover are named. git matches the targets from the
// directory the command runs in, as the command itself would.
async function affectedSubmoduleRecord(
  gitDirectory: string,
  affectedTargets: string[],
  neutralization: string[],
): Promise<Record<string, unknown>> {
  if (affectedTargets.length === 0) return {};
  const listing = await indexListing(
    gitDirectory,
    ["--full-name", "--", ...affectedTargets],
    neutralization,
  );
  if (!listing.ok)
    return {
      affectedSubmodulesNotInspected: `<unavailable: ${listing.reason}>`,
    };
  const paths = gitlinkPaths(listing.stdout);
  return paths.length === 0
    ? {}
    : { affectedSubmodulesNotInspected: boundedList(paths) };
}
