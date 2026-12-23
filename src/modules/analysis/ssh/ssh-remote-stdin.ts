// Whether an ssh hands its stdin to the far side, and whether the remote command there runs it as code.

import { basename } from "node:path";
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
import { normalizeShellRedirections } from "../shell/shell-redirections.ts";
import { isSubstitutionSegment } from "../shell/shell-substitution-lex.ts";
import type { ShellSegment } from "../shell/shell-token.ts";
import { quoteSubstitutions } from "./quoted-substitutions.ts";
import { EXPANSION, endsExpansion, mayBeSplit } from "./ssh-expansions.ts";
import { isSshCommand, stdinRoute } from "./ssh-stdin-options.ts";
import {
  keepsStdin,
  passesStdin,
  runsStdin,
  segmentReader,
} from "./ssh-stdin-reader.ts";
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

/** How many ssh calls inside one another are read for expansions. Each level is
 *  lexed up to twice. */
const MAX_NESTED = 3;

/** An expansion in the place of the destination may hold options, and then the
 *  next word is the destination. A next word with a space is a command. */
export function sshStdinUse(
  words: readonly string[],
  sshIndex: number,
  depth = 0,
): SshStdinUse {
  const use = readStdinUse(words, sshIndex, depth);
  if (use.reaches !== true || use.runs) return use;
  const { destination = words.length } = readSshArguments(
    words,
    sshIndex + 1,
    LITERAL_SSH_READING,
  );
  const next = words[destination + 1] ?? " ";
  if (!EXPANSION.test(words[destination] ?? "") || /\s/.test(next)) return use;
  const other = readStdinUse(
    words.filter((_, at) => at !== destination),
    sshIndex,
    depth,
  );
  return other.runs ? other : use;
}

function readStdinUse(
  words: readonly string[],
  sshIndex: number,
  depth: number,
): SshStdinUse {
  if (!isSshCommand(words, sshIndex))
    return { reaches: undefined, runs: undefined };
  const start = sshIndex + 1;
  const { remoteCommand = words.length } = readSshArguments(
    words,
    start,
    LITERAL_SSH_READING,
  );
  if (
    words.slice(start, remoteCommand).some(mayBeSplit) ||
    words.slice(remoteCommand).some(endsExpansion)
  )
    return { reaches: true, runs: true };
  const route = stdinRoute(words, start);
  if (route === "nowhere") return { reaches: false, runs: false };
  if (route === "address") return { reaches: true, runs: undefined };
  if (EXPANSION.test(words[remoteCommand] ?? ""))
    return { reaches: true, runs: true };
  const remote = words.slice(remoteCommand).join(" ");
  return { reaches: true, runs: remoteRunsStdin(remote, depth) };
}

/** An empty command starts a login shell, which runs its stdin. A command
 *  string that holds more than one command (`sh -c 'a; b'`) is not looked
 *  into, and one too long to analyze in full gives `undefined`. */
function remoteRunsStdin(
  remoteCommand: string,
  depth: number,
): true | undefined {
  if (remoteCommand.trim() === "") return true;
  return withScanBudget(remoteCommand.length, () => {
    const { sanitizedCommand } = extractHeredocs(remoteCommand);
    const lex = lexSegmentsBounded(
      quoteSubstitutions(separatePlaceholders(sanitizedCommand)),
    );
    if (lex.truncated) return;
    const walked = newWalked();
    if (walkSegments(lex.segments, newAnalysisBudget(), walked)) return;
    return someCommandRunsStdin(walked, depth);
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

function someCommandRunsStdin(
  { parts, segmentHeads }: Walked,
  depth: number,
): true | undefined {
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
    if (reads && nestedSshRuns(segment, depth)) return true;
    const reader = reads
      ? segmentReader(part, segmentHeads[index] ?? [])
      : undefined;
    if (runsStdin(reader)) return true;
    noteFlow(flow, inner, reads, passesStdin(reader));
  }
  return;
}

/** Whether `segment` is an ssh whose far side may run the stdin it is given. */
function nestedSshRuns(
  { tokens, endedBy }: ShellSegment,
  depth: number,
): boolean {
  const { tokens: words, redirections } = normalizeShellRedirections(tokens);
  const values = words.map(({ value }) => value);
  const sshIndex = values.findIndex((value) => basename(value) === "ssh");
  if (sshIndex < 0 || endedBy === "&" || !keepsStdin(redirections))
    return false;
  return depth < MAX_NESTED
    ? sshStdinUse(values, sshIndex, depth + 1).runs === true
    : values.some((value) => /[$`]/.test(value));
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
