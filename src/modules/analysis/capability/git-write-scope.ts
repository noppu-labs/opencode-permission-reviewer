// Where a git mutation writes: the directory git runs in after its global options, and the directories init, clone and worktree name.

import {
  gitExecutionDirectory,
  UNRESOLVED_EXPANSION,
} from "../git/git-execution-directory.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import {
  type CommandDirectory,
  directoryCandidates,
} from "../walk/command-directories.ts";
import { classifyPath } from "./bash-mutation.ts";
import { type CapabilityFacts, recordWrite } from "./capability-facts.ts";
import type { CommandContext } from "./execution-classifiers.ts";

/** A variable that moves git's repository, work tree, index, objects or
 *  configuration away from the directory git runs in. */
const GIT_LOCATION_VARIABLE =
  /GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|CONFIG)/;
const LOCATION_VARIABLE =
  "a Git environment variable may move the repository, work tree or index";
const SHELL_EXPANDED_OPTION =
  "a Git global option names a path the shell expands";
const UNRESOLVED = "the directory Git runs in is unresolved";
const EXPANDED_OPERAND: CommandDirectory = {
  kind: "unknown",
  reason: "a Git operand names a directory the shell expands",
};
/** An operand whose value the shell decides beyond the shared expansion
 *  test: `~user`, or a bracket glob. */
const SHELL_EXPANDED = /(?:^~[^/])|\[/;

/** Subcommands that create or remove the directories their operands name. */
const NAMES_DIRECTORIES: ReadonlySet<string> = new Set([
  "init",
  "clone",
  "worktree",
]);
const SEPARATE_GIT_DIR = "--separate-git-dir=";

/** Whether a word anywhere in the command (an assignment before a command,
 *  an env argument, an export, a command string's text) names a variable
 *  that moves where git writes. */
export function namesGitLocation(
  segments: readonly { tokens: readonly ShellToken[] }[],
): boolean {
  return segments.some(({ tokens }) =>
    tokens.some(
      ({ raw, value }) =>
        GIT_LOCATION_VARIABLE.test(raw) || GIT_LOCATION_VARIABLE.test(value),
    ),
  );
}

/** Record the writes of the git mutation `cmd`, whose subcommand `sub` sits
 *  at `index`: the directory git runs in, and the directories the
 *  subcommand names. */
export function recordGitWrites(
  cmd: readonly ShellToken[],
  sub: string,
  index: number,
  facts: CapabilityFacts,
  context: CommandContext,
): void {
  const roots = { ...context, where: gitDirectory(cmd, index, context) };
  recordWrite(facts, ".", roots);
  // Outside the workspace git may run in a linked worktree whose repository lives in it.
  if (!insideWorkspace(roots.where, context)) facts.workspaceWrite = true;
  if (!NAMES_DIRECTORIES.has(sub)) return;
  for (const target of namedDirectories(cmd, index)) {
    const expanded =
      UNRESOLVED_EXPANSION.test(target) || SHELL_EXPANDED.test(target);
    recordWrite(
      facts,
      target,
      expanded ? { ...context, where: EXPANDED_OPERAND } : roots,
    );
  }
}

/** The command's directory with git's global options applied to each
 *  candidate; unknown when an option or a variable moves the repository,
 *  or a `-C` path cannot be resolved. */
export function gitDirectory(
  cmd: readonly ShellToken[],
  index: number,
  context: CommandContext,
): CommandDirectory {
  if (context.gitLocationVariable === true)
    return { kind: "unknown", reason: LOCATION_VARIABLE };
  const where = context.where ?? {
    kind: "certain",
    directory: context.directory,
  };
  const starts = directoryCandidates(where);
  if (starts.length === 0) return where;
  const values = cmd.map(({ value }) => value);
  // The shell expands a leading `~` and a bracket glob, which the option walk reads literally.
  if (
    values
      .slice(1, index)
      .some((value) => value.startsWith("~") || value.includes("["))
  )
    return { kind: "unknown", reason: SHELL_EXPANDED_OPTION };
  const directories = new Set<string>();
  for (const start of starts) {
    const run = gitExecutionDirectory(values, 0, index, start, []);
    if (run.directory === undefined)
      return { kind: "unknown", reason: run.reason ?? UNRESOLVED };
    directories.add(run.directory);
  }
  const [only] = directories;
  if (directories.size === 1 && only !== undefined)
    return { kind: "certain", directory: only };
  const reason = where.kind === "uncertain" ? where.reason : UNRESOLVED;
  return { kind: "uncertain", candidates: [...directories], reason };
}

/** Whether every directory git may run in is inside the workspace. */
function insideWorkspace(
  where: CommandDirectory,
  { directory, worktree }: CommandContext,
): boolean {
  const candidates = directoryCandidates(where);
  return (
    candidates.length > 0 &&
    candidates.every(
      (candidate) => classifyPath(candidate, directory, worktree).workspace,
    )
  );
}

/** The operands after the subcommand, and a `--separate-git-dir=` value.
 *  An option's separate value counts as an operand, the stricter reading. */
function namedDirectories(cmd: readonly ShellToken[], index: number): string[] {
  return cmd.slice(index + 1).flatMap(({ value }) => {
    if (value.startsWith(SEPARATE_GIT_DIR))
      return [value.slice(SEPARATE_GIT_DIR.length)];
    return value.startsWith("-") ? [] : [value];
  });
}
