import type { StartDirectory } from "../walk/command-directories.ts";
import { resolveActionClass } from "./action-class.ts";
import { hasWriteRedirect, redirectionWritesPath } from "./bash-mutation.ts";
import {
  type AnalysisRoots,
  type CapabilityFacts,
  newCapabilityFacts,
  type RecordedWrite,
  recordWrite,
} from "./capability-facts.ts";
import { assessmentFrom } from "./capability-report.ts";
import {
  type RunDirectories,
  runDirectories,
} from "./command-run-directories.ts";
import { classifyEffectiveCommand } from "./effective-command-classifiers.ts";
import type { CommandContext } from "./execution-classifiers.ts";
import { workTreeMoves } from "./git-work-tree-moves.ts";
import { namesGitLocation } from "./git-write-scope.ts";
import type {
  CapabilityAssessment,
  ParsedCommand,
  Redirection,
} from "./models/capability-types.ts";
import { classifyRemoteCommand } from "./network-classifiers.ts";
import { classifySegmentHeads } from "./segment-heads.ts";
import { classifyCredentialReads } from "./sensitive-path-reads.ts";
import {
  afterSubstitution,
  substitutionOperands,
} from "./substitution-tails.ts";
import { classifyTruncatedSegmentHeads } from "./truncated-segment-heads.ts";

/*
 * Bash capability analyzer.
 *
 * Walks a `ParsedCommand` and produces `CapabilityAssessment` facts — each one
 * `Provenanced<boolean | "unknown">` so the reviewer LLM and audit can weigh
 * claims by how reliably they were established. The analyzer never makes a
 * safety decision: it only describes what the action CAN do, what it APPEARS to
 * do, and how completely the command could be analyzed.
 *
 * Reuses the existing lexer's effective-command resolution (wrappers peeled,
 * command-string forms destructured) so privilege prefixes, absolute paths, and
 * `sh -c` bodies are handled consistently with the emergency brake.
 *
 * The passes run in a fixed order and accumulate into one `CapabilityFacts`
 * record. The action class depends on the order below: `claimClass` replaces
 * any earlier class, `claimUnsetClass` keeps the first claim, and
 * `resolveActionClass` fills the class only when no classifier claimed one.
 */

const HEREDOC = /^\d*<<-?$/;

interface CollectOptions {
  start?: StartDirectory;
  namedPaths?: boolean;
}

/** Analyze a parsed bash command and produce capability facts.
 *  `directory` and `worktree` are the workspace. The first command runs in
 *  `options.start`, `directory` when it is omitted; a start whose
 *  `directory` is undefined is unknown. */
export function analyzeCapability(
  parsed: ParsedCommand,
  directory: string,
  worktree: string,
  options: { start?: StartDirectory } = {},
): CapabilityAssessment {
  const facts = runPasses(parsed, directory, worktree, options);
  resolveActionClass(facts);
  return assessmentFrom(parsed, facts);
}

/** Every write target of a parsed command with the directory it is named
 *  from. `namedPaths: false` leaves out the files that git and patch commands
 *  name. The list is partial when `overflow` is set. */
export function collectWrites(
  parsed: ParsedCommand,
  directory: string,
  worktree: string,
  options: CollectOptions = {},
): { writes: readonly RecordedWrite[]; overflow: boolean } {
  const facts = runPasses(parsed, directory, worktree, options);
  return { writes: [...facts.writes.values()], overflow: facts.writesOverflow };
}

function runPasses(
  parsed: ParsedCommand,
  directory: string,
  worktree: string,
  options: CollectOptions,
): CapabilityFacts {
  const facts = newCapabilityFacts();
  const context: CommandContext = {
    directory,
    worktree,
    heredocOutputs: new Set(
      parsed.heredocs.map((h) => h.outputTarget).filter(Boolean) as string[],
    ),
    gitLocationVariable: namesGitLocation(parsed.segments),
    namedPaths: options.namedPaths ?? true,
  };
  const where = runDirectories(parsed, options.start ?? { directory });
  classifySegmentHeads(parsed.heads, facts);
  if (parsed.analysisTruncated)
    classifyTruncatedSegmentHeads(parsed.segments, facts);
  const continuations = afterSubstitution(parsed);
  const operands = substitutionOperands(parsed);
  const moved = workTreeMoves(parsed);
  parsed.effective.forEach((cmd, index) => {
    classifyEffectiveCommand(cmd, facts, {
      ...context,
      where: where.effective(index),
      afterSubstitution: continuations[index] === true,
      operandSubstitution: operands[index] === true,
      gitWorkTreeMoved: moved(index),
    });
  });
  classifyScriptFeeds(parsed, facts);
  classifyCredentialReads(parsed, facts);
  recordRedirectionWrites(
    parsed.redirections,
    facts,
    context,
    where.effectiveRedirection,
  );
  recordRedirectionWrites(
    parsed.segmentRedirections,
    facts,
    context,
    where.segmentRedirection,
  );
  recordHeredocWrites(parsed, facts, { ...context, where: where.orphan });
  return facts;
}

/** The commands that an ssh with no remote command runs on its far side are
 *  judged as an ssh with a remote command is, and an interpreter that runs
 *  code from a heredoc or here-string creates ad-hoc code. */
function classifyScriptFeeds(
  parsed: ParsedCommand,
  facts: CapabilityFacts,
): void {
  for (const cmd of parsed.remoteCommands ?? [])
    classifyRemoteCommand(cmd, facts);
  if (parsed.stdinCode === true) facts.createsAdHocCode = true;
}

/** Redirection `r` of entry `index` is classified from `whereOf(index, r)`. */
function recordRedirectionWrites(
  redirections: readonly (readonly Redirection[])[],
  facts: CapabilityFacts,
  roots: AnalysisRoots,
  whereOf: RunDirectories["segmentRedirection"],
): void {
  redirections.forEach((segRedirects, index) => {
    if (!hasWriteRedirect(segRedirects)) return;
    for (const r of segRedirects) {
      if (redirectionWritesPath(r))
        recordWrite(facts, r.target, { ...roots, where: whereOf(index, r) });
    }
  });
}

/** A heredoc's output target that the heredoc's own segment names in a
 *  write redirection was recorded with that segment's directory. Each segment
 *  with heredocs stands in for that many output targets of each name it
 *  writes, matched in order; any other target runs from no segment. */
function recordHeredocWrites(
  parsed: ParsedCommand,
  facts: CapabilityFacts,
  roots: AnalysisRoots,
): void {
  const covered = heredocSegmentTargets(parsed);
  for (const { outputTarget } of parsed.heredocs) {
    if (outputTarget === undefined) continue;
    const left = covered.get(outputTarget) ?? 0;
    if (left > 0) covered.set(outputTarget, left - 1);
    else recordWrite(facts, outputTarget, roots);
  }
}

/** For each name, how many heredoc output targets the segments with heredocs
 *  name in their own write redirections. */
function heredocSegmentTargets(parsed: ParsedCommand): Map<string, number> {
  const covered = new Map<string, number>();
  for (const redirections of parsed.segmentRedirections) {
    const heredocs = redirections.filter((r) => HEREDOC.test(r.operator));
    if (heredocs.length === 0) continue;
    const named = new Set(
      redirections.filter(redirectionWritesPath).map((r) => r.target),
    );
    for (const target of named)
      covered.set(target, (covered.get(target) ?? 0) + heredocs.length);
  }
  return covered;
}
