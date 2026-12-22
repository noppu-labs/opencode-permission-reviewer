// Git state record: the available snapshot of a contained repository, built from its status and the plan's demands.

import { UNRESOLVED_EXPANSION } from "../../analysis/git/git-execution-directory.ts";
import { boundedList, type PlannedGitActions } from "./git-command-plan.ts";
import type { Inspection } from "./git-inspection-gate.ts";
import { remoteRecord } from "./git-remote-evidence.ts";
import { rewriteEvidence } from "./git-rewrite-evidence.ts";
import { runGit } from "./git-run.ts";
import { submoduleRecord } from "./git-submodule-record.ts";

function unresolved(values: string[]): string[] {
  return values.filter((value) => UNRESOLVED_EXPANSION.test(value));
}

type GitRun = Awaited<ReturnType<typeof runGit>>;

export async function stateRecord(
  planned: PlannedGitActions,
  inspection: Extract<Inspection, { ok: true }>,
): Promise<Record<string, unknown>> {
  const { gitDirectory, neutralization, status: parsed } = inspection;
  const targets = affectedTargets(planned);
  const [mergeHead, rewrite, submodules] = await Promise.all([
    planned.commands.some((cmd) => ["add", "commit", "merge"].includes(cmd))
      ? runGit(
          gitDirectory,
          ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"],
          neutralization,
        )
      : undefined,
    rewriteEvidence(gitDirectory, planned, neutralization),
    submoduleRecord(
      inspection.repositoryRoot,
      gitDirectory,
      targets,
      neutralization,
    ),
  ]);
  const remotes = await remoteRecord(gitDirectory, planned, neutralization);
  const targetDiff = await affectedTargetDiff(
    gitDirectory,
    targets,
    neutralization,
  );
  return {
    status: "available",
    repositoryRoot: inspection.repositoryRoot,
    branch: parsed.branch,
    plannedCommands: planned.commands,
    commitRequested: planned.commit,
    // Before the file lists, so a cut at the size limit never hides a
    // destination or a target.
    ...remotes,
    discardTargets: boundedList(planned.discardTargets),
    removeTargets: boundedList(planned.removeTargets),
    unresolvedPlannedPaths: boundedList(
      unresolved([
        ...planned.plannedAdd,
        ...planned.discardTargets,
        ...planned.removeTargets,
      ]),
    ),
    plannedAdd: boundedList(planned.plannedAdd),
    preexistingStaged: boundedList(parsed.staged),
    ...mergeIndexRecord(mergeHead),
    ...(parsed.unmerged.length > 0
      ? { unmerged: boundedList(parsed.unmerged) }
      : {}),
    ...(rewrite === undefined ? {} : { rewrite }),
    unstaged: boundedList(parsed.unstaged),
    untracked: boundedList(parsed.untracked),
    ...numstatRecord(targetDiff),
    // After the target evidence, so a long submodule list cut at the size
    // limit never hides it.
    ...submodules,
  };
}

function mergeIndexRecord(
  mergeHead: GitRun | undefined,
): Record<string, string> {
  return mergeHead?.ok
    ? {
        indexContext: "merge-result-index",
        mergeHead: mergeHead.stdout.trim(),
        note: "the current index includes the in-progress merge result; this does not establish ownership or approval of every staged change",
      }
    : {};
}

function affectedTargets(planned: PlannedGitActions): string[] {
  return [
    ...new Set([...planned.discardTargets, ...planned.removeTargets]),
  ].filter((value) => !UNRESOLVED_EXPANSION.test(value));
}

function affectedTargetDiff(
  gitDirectory: string,
  affectedTargets: string[],
  neutralization: string[],
): Promise<GitRun> | undefined {
  return affectedTargets.length === 0
    ? undefined
    : runGit(
        gitDirectory,
        [
          "diff",
          "--numstat",
          "--no-ext-diff",
          "--ignore-submodules=dirty",
          "--",
          ...affectedTargets,
        ],
        neutralization,
      );
}

function numstatRecord(targetDiff: GitRun | undefined): Record<string, string> {
  if (targetDiff === undefined) return {};
  return targetDiff.ok
    ? {
        affectedTargetNumstat:
          targetDiff.stdout.slice(0, 8_000) || "<no unstaged diff>",
      }
    : { affectedTargetNumstat: `<unavailable: ${targetDiff.reason}>` };
}
