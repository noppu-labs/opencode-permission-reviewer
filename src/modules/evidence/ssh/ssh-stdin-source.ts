// The file a pipeline feeds into ssh's stdin: its producing command, the evidence read for the file,
// and the preflight denial when the file is missing.

import { basename, isAbsolute } from "node:path";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import { includeEvidenceFile } from "../files/evidence-file-reader.ts";
import { type FileEvidence, isMissingFile } from "../files/file-evidence.ts";
import type { EvidenceScope } from "../providers/provider.ts";
import { catSource } from "./ssh-command-segments.ts";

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

export function isPiped(segment: ShellCommandSegmentWithDirectory): boolean {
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

/** Something that may supply ssh's stdin and is not text in the command. */
export type StdinEvidence =
  FileEvidence | { status: "unresolved"; reason: string; path?: never };

/** What a pipe may give the ssh in `segment`: `piped`, the file its producer
 *  reads, or a mark that no one file is known. */
export function pipeEvidence(
  segment: ShellCommandSegmentWithDirectory,
  piped: FileEvidence | undefined,
): StdinEvidence[] {
  if (piped !== undefined) return [piped];
  return isPiped(segment)
    ? [
        {
          status: "unresolved",
          reason: "pipeline producer is not one regular cat file",
        },
      ]
    : [];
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
