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

/** `reaches`: ssh sends its stdin to the far side. `undefined` when it is not
 *  known to get any: it may be an operand, or it follows a wrapper that is not
 *  known or that may keep stdin (`xargs`). `runs`: the far side runs it as code.
 *  `false` only where ssh is known to drop it, `undefined` when the reading does
 *  not tell. */
export type SshStdinUse =
  | { reaches: true; runs: true | undefined }
  | { reaches: false; runs: false }
  | { reaches: undefined; runs: undefined };

const VARIABLE = /^\$(?:\w+|\{\w+\})$/;

/** A variable in the place of the destination may hold options, and the next
 *  word is the destination then. One that has a space is not. */
export function sshStdinUse(
  words: readonly string[],
  sshIndex: number,
): SshStdinUse {
  const use = readStdinUse(words, sshIndex);
  if (use.reaches !== true || use.runs) return use;
  const { destination = words.length } = readSshArguments(
    words,
    sshIndex + 1,
    LITERAL_SSH_READING,
  );
  const next = words[destination + 1] ?? " ";
  if (!VARIABLE.test(words[destination] ?? "") || /\s/.test(next)) return use;
  const other = readStdinUse(
    words.filter((_, at) => at !== destination),
    sshIndex,
  );
  return other.runs ? other : use;
}

function readStdinUse(words: readonly string[], sshIndex: number): SshStdinUse {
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
 *  is not known: a bracket that seems to close it may be a quoted one. Only
 *  `$NAME` and `${NAME}` are sure to be whole. */
function mayBeSplit(word: string): boolean {
  return /`|\$[[(]|\$\{(?!\w+\})/.test(word);
}

/** An empty command starts a login shell, which runs its stdin. A command
 *  string that holds more than one command (`sh -c 'a; b'`) is not looked
 *  into, and one too long to analyze in full gives `undefined`. */
function remoteRunsStdin(remoteCommand: string): true | undefined {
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

/** The state after the last segment read: whether the main line passes ssh's
 *  stdin on, whether its last command reads it, and whether the substitutions
 *  of that command, which share its stdin, pass it on. */
interface StdinFlow {
  passedOn: boolean;
  hostReads: boolean;
  innerPassedOn: boolean;
}

function someCommandRunsStdin({
  parts,
  segmentHeads,
}: Walked): true | undefined {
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
