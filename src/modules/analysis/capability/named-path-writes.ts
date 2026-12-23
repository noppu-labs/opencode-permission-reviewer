// Notes the files git restore, checkout, rm and mv, and patch, name and write, for the protected-config check only.

import type { ShellToken } from "../shell/shell-token.ts";
import type { CommandDirectory } from "../walk/command-directories.ts";
import { type CapabilityFacts, noteWrite } from "./capability-facts.ts";
import type { CommandContext } from "./execution-classifiers.ts";
import { gitNamedPaths } from "./git-named-paths.ts";
import { pathspecDirectory } from "./git-pathspec-directory.ts";
import { gitSubcommandOf } from "./git-subcommand-forms.ts";
import { under } from "./named-directory.ts";
import { patchNamedFiles } from "./patch-named-files.ts";

const FROM_TOP: CommandDirectory = {
  kind: "unknown",
  reason: "a Git pathspec names a path from the top of the work tree",
};
const FROM_EXPANSION: CommandDirectory = {
  kind: "unknown",
  reason: "patch changes to a directory the shell expands",
};

export function noteNamedPaths(
  cmd: ShellToken[],
  base: string,
  facts: CapabilityFacts,
  context: CommandContext,
): void {
  if (context.namedPaths === false) return;
  if (base === "git") noteGitPaths(cmd, facts, context);
  else if (base === "patch" || base === "gpatch")
    notePatchFiles(cmd.slice(1), facts, context);
}

/** Note `path`, named from `from` below the directory the command runs in. With
 *  `hidden` it may be named from elsewhere, so it is noted from an unknown
 *  directory too, and only from there when a variable stands for `from`. */
function noteFrom(
  facts: CapabilityFacts,
  path: string,
  from: string,
  where: CommandDirectory,
  hidden: CommandDirectory | undefined,
): void {
  if (hidden !== undefined) noteWrite(facts, path, hidden);
  if (!/[$`]/.test(from)) noteWrite(facts, under(from, path), where);
}

function noteGitPaths(
  cmd: ShellToken[],
  facts: CapabilityFacts,
  context: CommandContext,
): void {
  const { where } = context;
  const { sub, index } = gitSubcommandOf(cmd);
  if (where === undefined || sub === undefined || index === undefined) return;
  const named = gitNamedPaths(sub, cmd, index);
  if (named.length === 0) return;
  const { from, hidden } = pathspecDirectory(cmd, index, context);
  for (const { path, top } of named) {
    // `$X` may be a branch, or a path from any directory.
    const base = /^[^/]*[$`]/.test(path) ? "" : from;
    noteFrom(facts, path, base, where, top ? FROM_TOP : hidden);
  }
}

function notePatchFiles(
  args: readonly ShellToken[],
  facts: CapabilityFacts,
  { where }: CommandContext,
): void {
  if (where === undefined) return;
  for (const { files, directory, expanded } of patchNamedFiles(args))
    for (const file of files)
      noteFrom(
        facts,
        file,
        directory,
        where,
        expanded ? FROM_EXPANSION : undefined,
      );
}
