// The evidence for what redirections give an ssh's stdin (`ssh h bash < p.sh`), within the size left by the rest of the evidence.

import { isAbsolute } from "node:path";
import { evidenceJson } from "../../../utils/evidence-json.ts";
import { UNRESOLVED_EXPANSION } from "../../analysis/git/git-execution-directory.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import { includeEvidenceFile } from "../files/evidence-file-reader.ts";
import { stdinSignals } from "../files/evidence-signals.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import type { EvidenceScope } from "../providers/provider.ts";
import type { SshCall } from "./ssh-call.ts";
import type { StdinEvidence } from "./ssh-stdin-source.ts";

/** Room for what a file adds to a record beside its own evidence. */
const FIELD_CHARS = 600;

/** The characters of evidence still free, shared by every file read here. */
export interface EvidenceRoom {
  left: number;
}

/** One entry per source that is not text in the command. It is never a ground
 *  for `deterministicDenial`. `sent`: the ssh is a line of a script that runs
 *  on the far side, and so are the files it names. */
export async function redirectedEvidence(
  { stdinFrom }: SshCall,
  segment: ShellCommandSegmentWithDirectory,
  scope: EvidenceScope,
  room: EvidenceRoom,
  sent: boolean,
): Promise<StdinEvidence[]> {
  const found: StdinEvidence[] = [];
  for (const source of stdinFrom) {
    if (source.kind === "unnamed")
      found.push({
        status: "unresolved",
        reason: "the redirection into ssh does not name a file",
      });
    if (source.kind !== "file") continue;
    const reason = sent
      ? "the redirected file is on the far side of another ssh"
      : unreadable(source.path, segment);
    const file =
      reason === undefined
        ? // biome-ignore lint/performance/noAwaitInLoops: each file is read within the room the ones before it left
          await fileWithin(source.path, segment, scope, room.left - FIELD_CHARS)
        : unavailable(source.path, reason);
    room.left -= sizeOf(file) + FIELD_CHARS;
    found.push(file);
  }
  return found;
}

/** Why the path cannot be looked up here. */
function unreadable(
  path: string,
  { directory, directoryReason }: ShellCommandSegmentWithDirectory,
): string | undefined {
  if (UNRESOLVED_EXPANSION.test(path) || path.startsWith("~"))
    return "the redirected file is not one literal path";
  return directory === undefined && !isAbsolute(path)
    ? (directoryReason ?? "working directory of ssh is unresolved")
    : undefined;
}

function unavailable(path: string, reason: string): FileEvidence {
  return { source: "file", path, status: "unavailable", reason };
}

/** What the file adds to its record: its evidence, and its signals, which
 *  repeat URLs of the text. */
function sizeOf(file: FileEvidence): number {
  return evidenceJson([file, stdinSignals([file])]).length;
}

/** The file, cut so that its evidence takes at most `room` characters: JSON
 *  escapes make it longer than the text read. */
async function fileWithin(
  path: string,
  segment: ShellCommandSegmentWithDirectory,
  scope: EvidenceScope,
  room: number,
  limit = Math.max(1, room),
): Promise<FileEvidence> {
  const file = await includeEvidenceFile(
    path,
    segment.directory ?? scope.directory,
    scope.directory,
    scope.worktree,
    limit,
  );
  const size = sizeOf(file);
  if (file.content === undefined || size <= room || limit === 1) return file;
  const read = file.includedBytes ?? limit;
  const smaller = Math.min(read - (size - room), (read * room) / size);
  return fileWithin(
    path,
    segment,
    scope,
    room,
    Math.max(1, Math.floor(smaller)),
  );
}
