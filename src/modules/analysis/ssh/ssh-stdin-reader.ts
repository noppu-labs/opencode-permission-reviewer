// Which command reads the stdin that one segment of a remote command is given, through wrappers, nested ssh calls and containers.

import { containerCommand } from "../capability/container-exec.ts";
import { sudoStartsShell } from "../capability/login-shells.ts";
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
import { headsPassStdin, stdinRoute } from "./ssh-stdin-options.ts";

/** What reads the stdin a segment was given: the words of one command, a
 *  login shell, or a container that does not get it. */
export type StdinReader = readonly ShellToken[] | "login-shell" | "no-stdin";

type CommandParts = Omit<SegmentFeedParts, "segment" | "stdinShells">;

/** Containers started inside one another that are followed. */
const MAX_CONTAINERS = 8;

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
 *  redirections leave it that. In a container, the command there. */
function stdinReader(
  part: CommandParts,
  heads: readonly PeeledHead[],
  containers: number,
): StdinReader | undefined {
  if (!headsPassStdin(heads) || !heads.every(nestedSshPassesStdin)) return;
  const [command, ...others] = part.effective;
  if (command === undefined)
    return startsLoginShell(part, heads) ? "login-shell" : undefined;
  if (others.length > 0 || !keepsStdin(part.redirections[0] ?? [])) return;
  const inside = containerCommand(command);
  if (inside === undefined) return command;
  if (inside === "no-stdin") return inside;
  if (containers >= MAX_CONTAINERS) return;
  const innerHeads: PeeledHead[] = [];
  const { commands, ...walked } = analyzeSegmentRedirections(
    { tokens: [...inside] },
    undefined,
    innerHeads,
  );
  if (walked.truncated) return;
  return stdinReader(
    { ...walked, effective: commands },
    innerHeads,
    containers + 1,
  );
}

/** Whether a segment without a command leaves its stdin to a login shell:
 *  that of an ssh with no remote command, or of `sudo -i`. */
function startsLoginShell(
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

function keepsStdin(redirections: readonly ShellRedirection[]): boolean {
  const own = redirections.filter((one) => !keepsOwnStdin(one));
  return stdinSource(own).kind === "pipe";
}

export function runsStdin(reader: StdinReader | undefined): boolean {
  if (reader === undefined || reader === "no-stdin") return false;
  return reader === "login-shell" || runsStdinAsCode(reader);
}

/** Whether the reader is a plain `cat`, of `/dev/stdin` too. */
export function passesStdin(reader: StdinReader | undefined): boolean {
  return (
    Array.isArray(reader) &&
    catPassesStdin(reader.filter(({ value }) => !isStdinPath(value)))
  );
}
