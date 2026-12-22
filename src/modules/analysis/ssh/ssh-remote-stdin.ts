// Whether the remote command of an ssh runs, as code, the script that arrives on ssh's stdin.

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
import { headsPassStdin, sshPassesStdin } from "./ssh-stdin-options.ts";
import { readSshArguments } from "./ssh-value-options.ts";

/** What reads the stdin a segment was given: the words of one command, or the
 *  login shell of an ssh with no remote command. */
type StdinReader = ShellToken[] | "login-shell";

/** Whether the `ssh` at `sshIndex` of `words` has the far side run, as code,
 *  what arrives on its stdin. */
export function sshRunsStdin(
  words: readonly string[],
  sshIndex: number,
): boolean {
  if (!sshPassesStdin(words, sshIndex)) return false;
  const { remoteCommand } = readSshArguments(words, sshIndex + 1);
  return remoteRunsStdin(words.slice(remoteCommand ?? words.length).join(" "));
}

/** Whether `remoteCommand` runs its stdin as code. An empty one starts a
 *  login shell, which does. A command string that holds more than one command
 *  (`sh -c 'a; b'`) is not looked into, and a command too long to analyze in
 *  full gives false. */
function remoteRunsStdin(remoteCommand: string): boolean {
  if (remoteCommand.trim() === "") return true;
  return withScanBudget(remoteCommand.length, () => {
    const { sanitizedCommand } = extractHeredocs(remoteCommand);
    const lex = lexSegmentsBounded(separatePlaceholders(sanitizedCommand));
    if (lex.truncated) return false;
    const walked = newWalked();
    const stopped = walkSegments(lex.segments, newAnalysisBudget(), walked);
    return !stopped && someCommandRunsStdin(walked);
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
  return sshPassesStdin(
    tokens.map(({ value }) => value),
    index,
  );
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
