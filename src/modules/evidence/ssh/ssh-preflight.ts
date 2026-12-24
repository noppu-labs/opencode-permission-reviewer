// Whether an ssh in a request could hold a preflight denial, without reading a file.

import { basename } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import { startSegments } from "../files/start-segments.ts";
import { sourceCommand } from "../providers/source-command.ts";
import {
  catSource,
  findSshIndex,
  parseSsh,
  type SshInvocation,
} from "./ssh-command-segments.ts";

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

/** The file `producer` pipes into `segment`, when it is a plain `cat`. */
export function pipedFile(
  segment: ShellCommandSegmentWithDirectory,
  producer: ShellCommandSegmentWithDirectory | undefined,
): string | undefined {
  return (segment.preceding === "|" || segment.preceding === "|&") && producer
    ? catSource(producer.tokens)
    : undefined;
}

/** Whether `deterministicDenial` would look at a file for the ssh at
 *  `segmentIndex`: it pipes in a file that no earlier command may create. */
function needsStdinFile(
  segments: ShellCommandSegmentWithDirectory[],
  segmentIndex: number,
): boolean {
  const segment = segments[segmentIndex];
  const found = pipelineProducer(segments, segmentIndex);
  return (
    segment !== undefined &&
    found !== undefined &&
    pipedFile(segment, found.producer) !== undefined &&
    !earlierSegments(segments, found.index).some(mayCreateFile)
  );
}

// Redirect targets are not kept in segment tokens, so any earlier command with
// tokens other than `cd` may be the one that creates the file. A redirect-only
// command has no tokens and does not count. The stdin record still reports the
// file as missing.
export function mayCreateFile(
  segment: ShellCommandSegmentWithDirectory,
): boolean {
  const [head] = segment.tokens;
  return head !== undefined && basename(head) !== "cd";
}

export function sshInvocation(tokens: string[]): SshInvocation | undefined {
  const sshIndex = findSshIndex(tokens);
  if (sshIndex < 0) return;
  return parseSsh(tokens, sshIndex);
}

/** Whether the ssh evidence of `request` could hold a preflight denial. Reads
 *  no file. A command that cannot be read counts as one that could. */
export function mayGivePreflightDenial(request: PermissionRequest): boolean {
  if (request.permission !== "bash") return false;
  try {
    const segments = startSegments(sourceCommand(request), {
      directory: undefined,
    });
    return segments.some(
      ({ tokens }, index) =>
        sshInvocation(tokens) !== undefined && needsStdinFile(segments, index),
    );
  } catch {
    return true;
  }
}
