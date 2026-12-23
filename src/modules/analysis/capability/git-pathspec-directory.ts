// The directory a git command's paths are named from, for the protected-config check only.

import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { UNRESOLVED_EXPANSION } from "../git/git-execution-directory.ts";
import { takesSeparateValue } from "../git/git-global-options.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import type { CommandDirectory } from "../walk/command-directories.ts";
import type { CommandContext } from "./execution-classifiers.ts";
import { joinDirectories } from "./named-directory.ts";

const MOVED: CommandDirectory = {
  kind: "unknown",
  reason: "something in the command may move the Git work tree",
};
const EXPANDED: CommandDirectory = {
  kind: "unknown",
  reason: "git changes to a directory the shell expands",
};
const MOVES_WORK_TREE = /^--(?:git-dir|work-tree)/;
const SETTING_OPTION = /^(?:-c|--config-env)/;

interface PathspecDirectory {
  /** The `-C` directories joined, named from where the command runs. */
  from: string;
  /** Set when the paths may be named from another directory than `from`. */
  hidden?: CommandDirectory | undefined;
}

/** Read from the words before the subcommand at `index`. A variable or `-c`
 *  setting that does not move the work tree hides nothing, so a command in a
 *  known project is not matched by names. An absolute `-C` holds after a
 *  directory that is unknown. */
export function pathspecDirectory(
  cmd: readonly ShellToken[],
  index: number,
  { where, gitWorkTreeMoved }: CommandContext,
): PathspecDirectory {
  const { directories, moved } = globalOptions(cmd.slice(1, index));
  const from = joinDirectories(directories);
  if (gitWorkTreeMoved === true || moved) return { from, hidden: MOVED };
  if (directories.some(expands)) return { from, hidden: EXPANDED };
  const unknown = where?.kind === "unknown" && !isAbsolute(from);
  return { from, hidden: unknown ? where : undefined };
}

/** The `-C` directories, and whether an option moves the work tree. */
function globalOptions(words: readonly ShellToken[]): {
  directories: string[];
  moved: boolean;
} {
  const directories: string[] = [];
  let moved = false;
  for (let at = 0; at < words.length; at += 1) {
    const option = words[at]?.value ?? "";
    let value = "";
    if (takesSeparateValue(option)) {
      at += 1;
      value = fromHome(words[at]);
    }
    if (option === "-C") directories.push(value);
    moved ||=
      MOVES_WORK_TREE.test(option) ||
      (SETTING_OPTION.test(option) &&
        /core\.worktree/i.test(`${option} ${value}`));
  }
  return { directories, moved };
}

function expands(directory: string): boolean {
  return (
    directory.startsWith("~") ||
    /[[\]]/.test(directory) ||
    UNRESOLVED_EXPANSION.test(directory)
  );
}

function fromHome(token: ShellToken | undefined): string {
  if (token === undefined) return "";
  return /^~(?:\/|$)/.test(token.raw)
    ? `${homedir()}${token.value.slice(1)}`
    : token.value;
}
