// The directory a git command's paths are named from, for the protected-config check only.

import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { takesSeparateValue } from "../git/git-global-options.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import type { CommandDirectory } from "../walk/command-directories.ts";
import type { CommandContext } from "./execution-classifiers.ts";
import { gitDirectory } from "./git-write-scope.ts";

const MOVED: CommandDirectory = {
  kind: "unknown",
  reason: "a variable may move the Git work tree",
};

/** `gitDirectory`, read more closely so that a command in a known project is
 *  not matched by names: only what moves the work tree makes it unknown,
 *  `-C ~/project` is resolved, and an absolute `-C` holds after a directory
 *  that is unknown. */
export function pathspecDirectory(
  cmd: readonly ShellToken[],
  index: number,
  context: CommandContext,
): CommandDirectory {
  if (context.gitWorkTreeMoved === true) return MOVED;
  const words = [
    ...withoutOtherConfig(cmd.slice(0, index).map(fromHome)),
    ...cmd.slice(index),
  ];
  const at = words.length - (cmd.length - index);
  const absolute = words
    .slice(1, at)
    .some(({ value }, before) =>
      value === "-C"
        ? isAbsolute(words[before + 2]?.value ?? "")
        : value.startsWith("-C/"),
    );
  const where: CommandDirectory | undefined =
    absolute && context.where?.kind === "unknown"
      ? { kind: "certain", directory: "/" }
      : context.where;
  return gitDirectory(words, at, {
    ...context,
    ...(where !== undefined && { where }),
    gitLocationVariable: false,
  });
}

/** The words before the subcommand without the `-c` and `--config-env`
 *  settings of any key but `core.worktree`. */
function withoutOtherConfig(words: readonly ShellToken[]): ShellToken[] {
  const kept: ShellToken[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at];
    if (word === undefined) break;
    const taken = takesSeparateValue(word.value) ? 2 : 1;
    const option = words.slice(at, at + taken);
    if (
      !/^(?:-c|--config-env)/.test(word.value) ||
      option.some(({ value }) => /core\.worktree/i.test(value))
    )
      kept.push(...option);
    at += taken - 1;
  }
  return kept;
}

function fromHome(token: ShellToken): ShellToken {
  if (!/^~(?:\/|$)/.test(token.raw)) return token;
  return { ...token, value: `${homedir()}${token.value.slice(1)}` };
}
