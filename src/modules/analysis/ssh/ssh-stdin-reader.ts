// Which command reads the stdin that one segment of a remote command is given, through wrappers, nested ssh calls and containers.

import { containerCommand } from "../capability/container-exec.ts";
import { suCommand, sudoStartsShell } from "../capability/login-shells.ts";
import { runsStdinAsCode } from "../capability/stdin-interpreters.ts";
import { analyzeSegmentRedirections } from "../shell/shell-effective-commands.ts";
import {
  isStdinPath,
  keepsOwnStdin,
  opensInputSubstitution,
} from "../shell/shell-input-redirection.ts";
import type { ShellRedirection } from "../shell/shell-redirections.ts";
import type { SegmentFeedParts } from "../shell/shell-script-feed-input.ts";
import { catPassesStdin } from "../shell/shell-script-readers.ts";
import { stdinSource } from "../shell/shell-stdin-source.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import type { PeeledHead } from "../walk/walk-sink.ts";
import { EXPANSION } from "./ssh-expansions.ts";
import { headsPassStdin, stdinRoute } from "./ssh-stdin-options.ts";

/** What reads the stdin a segment was given: the words of one command, or a
 *  shell without a script: one that ssh or `sudo` starts without a command, or
 *  one with `-c` and `-s`, where `sh` may read stdin after its command string. */
export type StdinReader = readonly ShellToken[] | "shell";

type CommandParts = Omit<SegmentFeedParts, "segment">;

/** How many levels of `docker exec`, `su` and the like are followed. */
const MAX_INSIDE = 8;

/** The command that `command` starts in a container or as another user. */
function commandInside(
  command: readonly ShellToken[],
): readonly ShellToken[] | undefined {
  return containerCommand(command) ?? suCommand(command);
}

export function segmentReader(
  part: SegmentFeedParts,
  heads: readonly PeeledHead[],
): StdinReader | undefined {
  // A background command reads from /dev/null.
  if (part.segment.endedBy === "&") return;
  // `<(cmd)` is its script or its stdin.
  if (opensInputSubstitution(part.segment)) return;
  return stdinReader(part, heads, 0);
}

/** The command that reads the stdin given to `part`, if its wrappers and
 *  redirections leave it that. Where that starts another, the one inside. */
function stdinReader(
  part: CommandParts,
  heads: readonly PeeledHead[],
  depth: number,
): StdinReader | undefined {
  if (!headsPassStdin(heads) || !heads.every(nestedSshPassesStdin)) return;
  if (part.stdinShells.some(keepsStdin)) return "shell";
  const [command, ...others] = part.effective;
  if (command === undefined)
    return startsShell(part, heads) ? "shell" : undefined;
  if (others.length > 0 || !keepsStdin(part.redirections[0] ?? [])) return;
  const inside = commandInside(command);
  if (inside === undefined) return command;
  if (depth >= MAX_INSIDE) return;
  const innerHeads: PeeledHead[] = [];
  const { commands, ...walked } = analyzeSegmentRedirections(
    { tokens: [...inside] },
    undefined,
    innerHeads,
  );
  if (walked.truncated) return;
  return stdinReader({ ...walked, effective: commands }, innerHeads, depth + 1);
}

/** Whether a segment without a command leaves its stdin to the shell it starts:
 *  that of an ssh with no remote command, or of `sudo -i` or `sudo -s`. */
function startsShell(
  { bareSsh, segmentRedirections }: CommandParts,
  heads: readonly PeeledHead[],
): boolean {
  if (bareSsh.some(keepsStdin)) return true;
  const last = heads.at(-1);
  return (
    last !== undefined &&
    sudoStartsShell(last) &&
    keepsStdin(segmentRedirections)
  );
}

function nestedSshPassesStdin({ head, tokens, index }: PeeledHead): boolean {
  if (head !== "ssh") return true;
  const words = tokens.map(({ value }) => value);
  return stdinRoute(words, index + 1) === "session";
}

export function keepsStdin(redirections: readonly ShellRedirection[]): boolean {
  const own = redirections.filter((one) => !keepsOwnStdin(one));
  return stdinSource(own).kind === "pipe";
}

export function runsStdin(reader: StdinReader | undefined): boolean {
  if (reader === undefined) return false;
  // A command that is an expansion may be a shell.
  return (
    reader === "shell" ||
    EXPANSION.test(reader[0]?.value ?? "") ||
    runsStdinAsCode(reader)
  );
}

/** Whether the reader is a plain `cat`, of `/dev/stdin` too. */
export function passesStdin(reader: StdinReader | undefined): boolean {
  return (
    typeof reader === "object" &&
    catPassesStdin(reader.filter(({ value }) => !isStdinPath(value)))
  );
}
