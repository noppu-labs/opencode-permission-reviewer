// Whether an ssh hands its stdin to the far side, and whether the remote command there runs it as code.

import {
  newWalked,
  type Walked,
  walkSegments,
} from "../capability/command-walk.ts";
import { extractHeredocs } from "../capability/heredoc/heredoc-extractor.ts";
import { withScanBudget } from "../capability/heredoc/heredoc-scan-budget.ts";
import { separatePlaceholders } from "../capability/heredoc/heredoc-scripts.ts";
import { runsStdinAsCode } from "../capability/stdin-interpreters.ts";
import { COMPOUND_STARTS } from "../shell/command-header.ts";
import { opensInputSubstitution } from "../shell/shell-input-redirection.ts";
import { lexSegmentsBounded, newAnalysisBudget } from "../shell/shell-lexer.ts";
import type { ShellRedirection } from "../shell/shell-redirections.ts";
import type { SegmentFeedParts } from "../shell/shell-script-feed-input.ts";
import { catPassesStdin } from "../shell/shell-script-readers.ts";
import { stdinSource } from "../shell/shell-stdin-source.ts";
import type { ShellSegment, ShellToken } from "../shell/shell-token.ts";
import type { PeeledHead } from "../walk/walk-sink.ts";
import {
  headsPassStdin,
  isSshCommand,
  stdinRoute,
} from "./ssh-stdin-options.ts";
import { readSshArguments } from "./ssh-value-options.ts";

/** What reads the stdin a segment was given: the words of one command, or the
 *  login shell of an ssh with no remote command. */
type StdinReader = ShellToken[] | "login-shell";

/** What becomes of an ssh's stdin. */
export interface SshStdinUse {
  /** ssh is the command and sends its stdin to the far side. */
  reaches: boolean;
  /** The far side runs it as code. `false` only where ssh is known to drop
   *  it, `undefined` when the reading does not tell. */
  runs: boolean | undefined;
}

/** The use of the stdin of the `ssh` at `sshIndex` of `words`. */
export function sshStdinUse(
  words: readonly string[],
  sshIndex: number,
): SshStdinUse {
  if (!isSshCommand(words, sshIndex))
    return { reaches: false, runs: undefined };
  const route = stdinRoute(words, sshIndex + 1);
  if (route === "nowhere") return { reaches: false, runs: false };
  if (route === "address") return { reaches: true, runs: undefined };
  const { remoteCommand } = readSshArguments(words, sshIndex + 1);
  const remote = words.slice(remoteCommand ?? words.length).join(" ");
  return { reaches: true, runs: remoteRunsStdin(remote) };
}

/** An empty command starts a login shell, which runs its stdin. A command
 *  string that holds more than one command (`sh -c 'a; b'`) is not looked
 *  into, and one too long to analyze in full gives `undefined`. */
function remoteRunsStdin(remoteCommand: string): boolean | undefined {
  if (remoteCommand.trim() === "") return true;
  return withScanBudget(remoteCommand.length, () => {
    const { sanitizedCommand } = extractHeredocs(remoteCommand);
    const lex = lexSegmentsBounded(separatePlaceholders(sanitizedCommand));
    if (lex.truncated) return;
    const walked = newWalked();
    if (walkSegments(lex.segments, newAnalysisBudget(), walked)) return;
    return someCommandRunsStdin(walked) ? true : undefined;
  });
}

function someCommandRunsStdin({ parts, segmentHeads }: Walked): boolean {
  // Whether the segment before the current one passes ssh's stdin on.
  let passedOn = false;
  for (const [index, part] of parts.entries()) {
    if (isPiped(part.segment) && !passedOn) {
      // What a group reads is not followed: once another command feeds one,
      // nothing after it counts.
      if (opensGroup(part.segment)) return false;
      continue;
    }
    const reader = stdinReader(part, segmentHeads[index] ?? []);
    if (runsStdin(reader)) return true;
    passedOn = Array.isArray(reader) && catPassesStdin(reader);
  }
  return false;
}

function runsStdin(reader: StdinReader | undefined): boolean {
  if (reader === undefined) return false;
  return reader === "login-shell" || runsStdinAsCode(reader);
}

/** The command of the segment that reads the stdin the segment was given, if
 *  its wrappers and redirections leave it that. */
function stdinReader(
  part: SegmentFeedParts,
  heads: readonly PeeledHead[],
): StdinReader | undefined {
  // A background command reads from /dev/null.
  if (part.segment.endedBy === "&") return;
  // `<(cmd)` is its script or its stdin.
  if (opensInputSubstitution(part.segment)) return;
  if (!headsPassStdin(heads) || !heads.every(nestedSshPassesStdin)) return;
  const [command, ...others] = part.effective;
  if (command === undefined)
    return part.bareSsh.some(keepsStdin) ? "login-shell" : undefined;
  if (others.length > 0 || !keepsStdin(part.redirections[0] ?? [])) return;
  return [...command];
}

function nestedSshPassesStdin({ head, tokens, index }: PeeledHead): boolean {
  if (head !== "ssh") return true;
  const words = tokens.map(({ value }) => value);
  return stdinRoute(words, index + 1) === "session";
}

function keepsStdin(redirections: readonly ShellRedirection[]): boolean {
  return stdinSource(redirections).kind === "pipe";
}

function isPiped({ precededBy }: ShellSegment): boolean {
  return precededBy === "|" || precededBy === "|&";
}

function opensGroup({ tokens, endedBy }: ShellSegment): boolean {
  return endedBy === "(" || COMPOUND_STARTS.has(tokens[0]?.value ?? "");
}
