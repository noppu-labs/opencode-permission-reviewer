// Whether an ssh hands its stdin to the far side, and whether the remote command there runs it as code.

import {
  newWalked,
  type Walked,
  walkSegments,
} from "../capability/command-walk.ts";
import { extractHeredocs } from "../capability/heredoc/heredoc-extractor.ts";
import { withScanBudget } from "../capability/heredoc/heredoc-scan-budget.ts";
import { separatePlaceholders } from "../capability/heredoc/heredoc-scripts.ts";
import { COMPOUND_STARTS } from "../shell/command-header.ts";
import { lexSegmentsBounded, newAnalysisBudget } from "../shell/shell-lexer.ts";
import { isSubstitutionSegment } from "../shell/shell-substitution-lex.ts";
import type { ShellSegment } from "../shell/shell-token.ts";
import { quoteSubstitutions } from "./quoted-substitutions.ts";
import { isSshCommand, stdinRoute } from "./ssh-stdin-options.ts";
import { passesStdin, runsStdin, segmentReader } from "./ssh-stdin-reader.ts";
import { LITERAL_SSH_READING, readSshArguments } from "./ssh-value-options.ts";

/** What becomes of an ssh's stdin. */
export interface SshStdinUse {
  /** ssh sends its stdin to the far side. `undefined` when it is not known
   *  to be the command: an operand, or behind a wrapper that is not known. */
  reaches: boolean | undefined;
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
    return { reaches: undefined, runs: undefined };
  const start = sshIndex + 1;
  const { remoteCommand = words.length } = readSshArguments(
    words,
    start,
    LITERAL_SSH_READING,
  );
  if (words.slice(start, remoteCommand).some(mayBeSplit))
    return { reaches: true, runs: undefined };
  const route = stdinRoute(words, start);
  if (route === "nowhere") return { reaches: false, runs: false };
  if (route === "address") return { reaches: true, runs: undefined };
  const remote = words.slice(remoteCommand).join(" ");
  return { reaches: true, runs: remoteRunsStdin(remote) };
}

/** Whether an expansion in `word` may go on in the next words, which are then
 *  no options. Quotes and escapes are gone from the words, so where it ends
 *  is not known: any backtick counts, and any bracket but a plain `${NAME}`
 *  or a `$(…)` of one word. The `}` of `${X:-}` may be a quoted one. */
function mayBeSplit(word: string): boolean {
  const open = word.replace(/\$\{\w+\}|\$\([^()]*\)/g, "");
  return open.includes("`") || /\$[{[(]/.test(open);
}

/** An empty command starts a login shell, which runs its stdin. A command
 *  string that holds more than one command (`sh -c 'a; b'`) is not looked
 *  into, and one too long to analyze in full gives `undefined`. */
function remoteRunsStdin(remoteCommand: string): boolean | undefined {
  if (remoteCommand.trim() === "") return true;
  return withScanBudget(remoteCommand.length, () => {
    const { sanitizedCommand } = extractHeredocs(remoteCommand);
    const lex = lexSegmentsBounded(
      quoteSubstitutions(separatePlaceholders(sanitizedCommand)),
    );
    if (lex.truncated) return;
    const walked = newWalked();
    if (walkSegments(lex.segments, newAnalysisBudget(), walked)) return;
    return someCommandRunsStdin(walked);
  });
}

/** Whether each segment passes ssh's stdin on, for the main line and for the
 *  substitutions of its last command, which share that command's stdin. */
interface StdinFlow {
  passedOn: boolean;
  hostReads: boolean;
  innerPassedOn: boolean;
}

function someCommandRunsStdin({
  parts,
  segmentHeads,
}: Walked): boolean | undefined {
  const flow: StdinFlow = {
    passedOn: false,
    hostReads: false,
    innerPassedOn: false,
  };
  for (const [index, part] of parts.entries()) {
    const { segment } = part;
    const inner = isSubstitutionSegment(segment);
    const reads = readsStdin(segment, inner, flow);
    // What a group reads is not followed: once another command feeds one,
    // nothing after it counts.
    if (!reads && isPiped(segment) && opensGroup(segment)) return;
    const reader = reads
      ? segmentReader(part, segmentHeads[index] ?? [])
      : undefined;
    if (runsStdin(reader)) return true;
    noteFlow(flow, inner, reads, passesStdin(reader));
  }
  return;
}

function noteFlow(
  flow: StdinFlow,
  inner: boolean,
  reads: boolean,
  passedOn: boolean,
): void {
  if (inner) {
    flow.innerPassedOn = passedOn;
    return;
  }
  flow.passedOn = passedOn;
  flow.hostReads = reads;
}

function readsStdin(
  segment: ShellSegment,
  inner: boolean,
  flow: StdinFlow,
): boolean {
  if (isPiped(segment)) return inner ? flow.innerPassedOn : flow.passedOn;
  return !inner || flow.hostReads;
}

function isPiped({ precededBy }: ShellSegment): boolean {
  return precededBy === "|" || precededBy === "|&";
}

function opensGroup({ tokens, endedBy }: ShellSegment): boolean {
  return endedBy === "(" || COMPOUND_STARTS.has(tokens[0]?.value ?? "");
}
