// The file a pipeline or a redirection feeds into ssh's stdin: a pipeline's producing command, the
// evidence read for the file, and the preflight denial when a pipeline's file is missing.

import { basename, isAbsolute } from "node:path";
import { UNRESOLVED_EXPANSION } from "../../analysis/git/git-execution-directory.ts";
import { sshRunsStdin } from "../../analysis/ssh/ssh-remote-stdin.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import { includeEvidenceFile } from "../files/evidence-file-reader.ts";
import { type FileEvidence, isMissingFile } from "../files/file-evidence.ts";
import type { EvidenceScope } from "../providers/provider.ts";
import { catSource, findSshIndex } from "./ssh-command-segments.ts";

// The pipeline producer runs where IT runs, not where ssh runs: a group
// like `(cd sub && cat p.py) | ssh …` reads the stdin file from sub even
// though ssh itself executes in the outer directory. Walk back over
// paren markers to the producing command.
// A negative index reads `undefined`, which ends the walk at the start.
export function pipelineProducer(
  segments: ShellCommandSegmentWithDirectory[],
  segmentIndex: number,
): { producer: ShellCommandSegmentWithDirectory; index: number } | undefined {
  let producerIndex = segmentIndex - 1;
  let producer = segments[producerIndex];
  while (producer !== undefined && producer.tokens.length === 0) {
    producerIndex -= 1;
    producer = segments[producerIndex];
  }
  return producer === undefined
    ? undefined
    : { producer, index: producerIndex };
}

/** The segments before the pipeline producer. */
export function earlierSegments(
  segments: ReadonlyArray<ShellCommandSegmentWithDirectory>,
  producerIndex: number,
): ReadonlyArray<ShellCommandSegmentWithDirectory> {
  return segments.slice(0, Math.max(0, producerIndex));
}

function isPiped(segment: ShellCommandSegmentWithDirectory): boolean {
  return segment.preceding === "|" || segment.preceding === "|&";
}

export async function stdinEvidence(
  segment: ShellCommandSegmentWithDirectory,
  producer: ShellCommandSegmentWithDirectory | undefined,
  scope: EvidenceScope,
): Promise<FileEvidence | undefined> {
  const stdinPath =
    isPiped(segment) && producer ? catSource(producer.tokens) : undefined;
  if (stdinPath === undefined) return undefined;
  if (
    producer !== undefined &&
    producer.directory === undefined &&
    !isAbsolute(stdinPath)
  ) {
    return {
      source: "file",
      path: stdinPath,
      status: "unavailable",
      reason:
        producer.directoryReason ??
        "working directory of the pipeline producer is unresolved",
    };
  }
  return includeEvidenceFile(
    stdinPath,
    producer?.directory ?? segment.directory ?? scope.directory,
    scope.directory,
    scope.worktree,
    scope.maxChars,
  );
}

/** The evidence for the file redirected into ssh (`ssh h bash < p.sh`). It is
 *  never a ground for `deterministicDenial`. */
async function redirectedEvidence(
  inputFile: string,
  segment: ShellCommandSegmentWithDirectory,
  scope: EvidenceScope,
): Promise<FileEvidence> {
  const { directory } = segment;
  const unavailable = (reason: string): FileEvidence => ({
    source: "file",
    path: inputFile,
    status: "unavailable",
    reason,
  });
  if (UNRESOLVED_EXPANSION.test(inputFile) || inputFile.startsWith("~"))
    return unavailable("the redirected file is not one literal path");
  if (directory === undefined && !isAbsolute(inputFile))
    return unavailable(
      segment.directoryReason ?? "working directory of ssh is unresolved",
    );
  return includeEvidenceFile(
    inputFile,
    directory ?? scope.directory,
    scope.directory,
    scope.worktree,
    scope.maxChars,
  );
}

/** What is on ssh's stdin, and what becomes of it. */
export interface SshStdin {
  /** The one file it comes from, when there is one. */
  file?: FileEvidence;
  /** Why no file is known, when something other than text in the command
   *  supplies it. */
  unresolved?: string;
  /** A file, text or a pipe supplies it. */
  supplied: boolean;
  /** The far side runs it as code. */
  runs: boolean;
}

/** The stdin of the ssh in `segment`. A redirection of its own replaces the
 *  pipe, whose file is `piped`. */
export async function sshStdin(
  segment: ShellCommandSegmentWithDirectory,
  piped: FileEvidence | undefined,
  scope: EvidenceScope,
): Promise<SshStdin> {
  const { tokens, stdinFrom } = segment;
  const supplied = stdinFrom ? stdinFrom.kind !== "nothing" : isPiped(segment);
  const runs = supplied && sshRunsStdin(tokens, findSshIndex(tokens));
  if (stdinFrom?.kind === "file") {
    const file = await redirectedEvidence(stdinFrom.path, segment, scope);
    return { file, supplied, runs };
  }
  if (stdinFrom === undefined && piped !== undefined)
    return { file: piped, supplied, runs };
  const unresolved = unresolvedReason(segment);
  return {
    ...(unresolved === undefined ? {} : { unresolved }),
    supplied,
    runs,
  };
}

function unresolvedReason(
  segment: ShellCommandSegmentWithDirectory,
): string | undefined {
  if (segment.stdinFrom === undefined)
    return isPiped(segment)
      ? "pipeline producer is not one regular cat file"
      : undefined;
  return segment.stdinFrom.kind === "unnamed"
    ? "the redirection into ssh does not name a file"
    : undefined;
}

// Redirect targets are not kept in segment tokens, so any earlier command with
// tokens other than `cd` may be the one that creates the file. A redirect-only
// command has no tokens and does not count. The stdin record still reports the
// file as missing.
function mayCreateFile(segment: ShellCommandSegmentWithDirectory): boolean {
  const [head] = segment.tokens;
  return head !== undefined && basename(head) !== "cd";
}

export function deterministicDenial(
  stdin: FileEvidence | undefined,
  earlier: ReadonlyArray<ShellCommandSegmentWithDirectory>,
): string | undefined {
  if (!stdin) return;
  if (earlier.some(mayCreateFile)) return;
  if (isMissingFile(stdin)) {
    return `The file sent over stdin does not exist after a second check: ${stdin.path}. Create it and retry the command.`;
  }
  return;
}
