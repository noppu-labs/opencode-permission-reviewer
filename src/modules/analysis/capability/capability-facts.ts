// The fact record analyzeCapability threads through its passes, and the write-effect update they share.

import { resolve } from "node:path";
import type { EvidenceConfidence } from "../../../kernel/actor-context-types.ts";
import type { CapabilityActionClass } from "../../../kernel/reviewer-config.ts";
import {
  type CommandDirectory,
  directoryCandidates,
} from "../walk/command-directories.ts";
import { classifyPath } from "./bash-mutation.ts";

export type ClassConfidence = Extract<
  EvidenceConfidence,
  "high" | "medium" | "low"
>;

/** Facts accumulated across the analyzer's passes. Every boolean starts
 *  false and is only ever set to true; `writes` and `destinations` only grow. `dominantClass` and `classConfidence`
 *  change together, in pass order. */
export interface CapabilityFacts {
  executesCode: boolean;
  executesRepositoryCode: boolean;
  createsAdHocCode: boolean;
  invokesTestRunner: boolean;
  invokesPackageLifecycle: boolean;
  temporaryWrite: boolean;
  workspaceWrite: boolean;
  externalWrite: boolean;
  deletion: boolean;
  networkObserved: boolean;
  networkPossible: boolean;
  childProcesses: boolean;
  persistence: boolean;
  privilegeEscalation: boolean;
  remoteEnabled: boolean;
  remoteMutation: boolean;
  gitObserved: boolean;
  gitMutation: boolean;
  credentialRead: boolean;
  sawReadOnlyExecutable: boolean;
  sawUnknownExecutable: boolean;
  destinations: string[];
  /** Each distinct write target with the directory it was named from. */
  writes: RecordedWrite[];
  writeKeys: Set<string>;
  /** More distinct targets were recorded than `MAX_RECORDED_WRITES` keeps. */
  writesOverflow: boolean;
  dominantClass: CapabilityActionClass;
  classConfidence: ClassConfidence;
}

/** A write target as the command words name it, with where the command runs. */
export interface RecordedWrite {
  target: string;
  where: CommandDirectory;
}

/** Distinct targets kept for a command; past it `writesOverflow` is set. */
export const MAX_RECORDED_WRITES = 2000;

/** The directories write targets are classified against. `directory` and
 *  `worktree` are the workspace; `where` is the directory the command that
 *  names a target runs in, and absent means `directory`. */
export interface AnalysisRoots {
  directory: string;
  worktree: string;
  where?: CommandDirectory;
}

/** A target that does not depend on the directory it is named from. */
const NOT_RELATIVE = /^(?:[/&]|~(?:\/|$)|[A-Za-z]:[\\/]|$)/;
/** A target whose first path component the shell expands (`$HOME/x`, `$(…)`, `~user/x`,
 *  `{/a,b}`): it may name an absolute path, so where it lands need not depend on the directory. */
const EXPANDED_LEAD = /^(?:~|[^/]*[$`{])/;

export function newCapabilityFacts(): CapabilityFacts {
  return {
    executesCode: false,
    executesRepositoryCode: false,
    createsAdHocCode: false,
    invokesTestRunner: false,
    invokesPackageLifecycle: false,
    temporaryWrite: false,
    workspaceWrite: false,
    externalWrite: false,
    deletion: false,
    networkObserved: false,
    networkPossible: false,
    childProcesses: false,
    persistence: false,
    privilegeEscalation: false,
    remoteEnabled: false,
    remoteMutation: false,
    gitObserved: false,
    gitMutation: false,
    credentialRead: false,
    sawReadOnlyExecutable: false,
    sawUnknownExecutable: false,
    destinations: [],
    writes: [],
    writeKeys: new Set(),
    writesOverflow: false,
    dominantClass: "unknown",
    classConfidence: "low",
  };
}

/** Record the temporary, workspace or external write a target path makes.
 *  A relative target lands in each directory the command may run in; where
 *  that is unknown, it may land anywhere. */
export function recordWrite(
  facts: CapabilityFacts,
  target: string,
  roots: AnalysisRoots,
): void {
  const { directory, worktree, where } = roots;
  noteWrite(facts, target, where ?? { kind: "certain", directory });
  if (where === undefined || NOT_RELATIVE.test(target)) {
    recordPath(facts, classifyPath(target, directory, worktree));
    return;
  }
  // Never fewer scopes than the session-root reading such a target had before directories.
  if (EXPANDED_LEAD.test(target))
    recordPath(facts, classifyPath(target, directory, worktree));
  const candidates = directoryCandidates(where);
  // From an unknown directory a relative target may land anywhere, the workspace among the
  // places (`../x` from a directory inside it).
  if (candidates.length === 0) {
    recordPath(facts, classifyPath(target, directory, worktree));
    facts.workspaceWrite = true;
    facts.externalWrite = true;
  }
  for (const from of candidates)
    recordPath(facts, classifyPath(resolve(from, target), directory, worktree));
}

function noteWrite(
  facts: CapabilityFacts,
  target: string,
  where: CommandDirectory,
): void {
  const key = JSON.stringify([target, where]);
  if (facts.writeKeys.has(key)) return;
  if (facts.writes.length >= MAX_RECORDED_WRITES) {
    facts.writesOverflow = true;
    return;
  }
  facts.writeKeys.add(key);
  facts.writes.push({ target, where });
}

function recordPath(
  facts: CapabilityFacts,
  cls: ReturnType<typeof classifyPath>,
): void {
  if (cls.temporary) facts.temporaryWrite = true;
  if (cls.workspace) facts.workspaceWrite = true;
  if (cls.external) facts.externalWrite = true;
}
