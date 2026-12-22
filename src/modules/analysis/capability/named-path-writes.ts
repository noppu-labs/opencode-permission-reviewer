// Notes the files git restore, checkout, rm and mv, and patch, name and write, for the protected-config check only.

import type { ShellToken } from "../shell/shell-token.ts";
import type { CommandDirectory } from "../walk/command-directories.ts";
import { type CapabilityFacts, noteWrite } from "./capability-facts.ts";
import type { CommandContext } from "./execution-classifiers.ts";
import { gitNamedPaths } from "./git-named-paths.ts";
import { pathspecDirectory } from "./git-pathspec-directory.ts";
import { gitSubcommandOf } from "./git-subcommand-forms.ts";
import { patchNamedFiles } from "./patch-named-files.ts";

const FROM_TOP: CommandDirectory = {
  kind: "unknown",
  reason: "a Git pathspec names a path from the top of the work tree",
};
const FROM_EXPANSION: CommandDirectory = {
  kind: "unknown",
  reason: "patch changes to a directory the shell expands",
};

/** Note the files `cmd` names and writes. The write facts and the action
 *  class stay as the other classifiers set them. */
export function noteNamedPaths(
  cmd: ShellToken[],
  base: string,
  facts: CapabilityFacts,
  context: CommandContext,
): void {
  if (base === "git") noteGitPaths(cmd, facts, context);
  else if (base === "patch" || base === "gpatch")
    notePatchFiles(cmd.slice(1), facts, context);
}

function noteGitPaths(
  cmd: ShellToken[],
  facts: CapabilityFacts,
  context: CommandContext,
): void {
  const { sub, index } = gitSubcommandOf(cmd);
  if (sub === undefined || index === undefined) return;
  const named = gitNamedPaths(sub, cmd, index);
  if (named.length === 0) return;
  const where = pathspecDirectory(cmd, index, context);
  for (const { path, top } of named)
    noteWrite(facts, path, top ? FROM_TOP : where);
}

function notePatchFiles(
  args: readonly ShellToken[],
  facts: CapabilityFacts,
  { where }: CommandContext,
): void {
  if (where === undefined) return;
  const { files, expanded } = patchNamedFiles(args);
  for (const file of files)
    noteWrite(facts, file, expanded ? FROM_EXPANSION : where);
}
