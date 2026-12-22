// The evidence for what redirections give the ssh calls of a command (`ssh h bash < p.sh`): entries after the records, within the room those leave.

import { isAbsolute } from "node:path";
import { evidenceJson } from "../../../utils/evidence-json.ts";
import { UNRESOLVED_EXPANSION } from "../../analysis/git/git-execution-directory.ts";
import type { StdinRedirection } from "../../analysis/shell/shell-input-redirection.ts";
import { sentLines } from "../../analysis/ssh/ssh-heredoc-lines.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import { contentEvidence } from "../files/evidence-content.ts";
import type { SshCallEvidence } from "./ssh-call-evidence.ts";
import {
  mayHoldPrivateKey,
  withoutContent,
  withoutKeyMarkers,
} from "./ssh-private-key.ts";
import { entryOf } from "./ssh-redirected-entries.ts";
import type { StdinFileReader } from "./ssh-stdin-files.ts";
import type { StdinEvidence, UnresolvedStdin } from "./ssh-stdin-source.ts";

/** Redirected sources shown for one request. */
const MAX_SOURCES = 64;
/** Less than any source takes: with no more room than this, none is read. */
const MIN_SOURCE_CHARS = 100;
/** Attempts to cut a file to the room left. */
const MAX_CUTS = 8;
const UNNAMED: UnresolvedStdin = {
  status: "unresolved",
  reason: "the redirection into ssh does not name a file",
};
const NOT_THE_COMMAND: UnresolvedStdin = {
  status: "unresolved",
  reason:
    "input is redirected, but ssh may be an operand here, so the input was not read",
};

/** Adds the redirected sources to their calls while they fit in `room`
 *  characters, and returns the number of redirections left out. After the
 *  first source that does not fit, no more files are opened and the rest are
 *  only counted. No content is shown with `holdBack`, or when one of the files
 *  opened may hold a private key. None is a ground for `deterministicDenial`. */
export async function addRedirected(
  pending: readonly CallSource[],
  command: string,
  readFile: StdinFileReader,
  { room, holdBack }: { room: number; holdBack: boolean },
): Promise<number> {
  const isSent = sentLines(command);
  let left = room;
  let held = holdBack;
  let notShown = 0;
  for (const [shown, one] of pending.entries()) {
    const { call } = one;
    const found =
      shown < MAX_SOURCES && left > MIN_SOURCE_CHARS
        ? // biome-ignore lint/performance/noAwaitInLoops: a file is opened only when the ones before it left room
          await sourceEvidence(one.source, call.segment, readFile, isSent)
        : undefined;
    held ||= mayHoldPrivateKey(found);
    const evidence =
      found && fitted(held ? withoutContent(found) : found, one, left);
    if (evidence === undefined) {
      notShown = pending
        .slice(shown)
        .reduce((sum, { times }) => sum + times, 0);
      call.notShown = notShown;
      break;
    }
    // A file is cut only to fill the room.
    left =
      evidence.status === "truncated"
        ? 0
        : left - sizeOf(call.number, evidence);
    call.redirected.push(evidence);
  }
  if (held) holdBackShown(pending);
  return notShown;
}

/** Takes the content also from the files before the one that may hold a key.
 *  The room this frees is not used. */
function holdBackShown(pending: readonly CallSource[]): void {
  for (const { call } of pending.slice(0, MAX_SOURCES))
    call.redirected = call.redirected.map(withoutContent);
}

/** One source of a call, with the number of redirections that name it. */
export interface CallSource {
  call: SshCallEvidence;
  source: Source;
  times: number;
}

type Source = Exclude<StdinRedirection, { kind: "text" }> | "not-the-command";

/** Each source once. Text is in the command itself. */
export function distinctSources(call: SshCallEvidence): CallSource[] {
  const sources = new Map<string, CallSource>();
  for (const redirection of call.stdinFrom) {
    if (redirection.kind === "text") continue;
    const source = call.isCommand ? redirection : "not-the-command";
    const key = JSON.stringify(source);
    const same = sources.get(key);
    if (same === undefined) sources.set(key, { call, source, times: 1 });
    else same.times += 1;
  }
  return [...sources.values()];
}

async function sourceEvidence(
  source: Source,
  segment: ShellCommandSegmentWithDirectory,
  readFile: StdinFileReader,
  isSent: ReturnType<typeof sentLines>,
): Promise<StdinEvidence> {
  if (source === "not-the-command") return NOT_THE_COMMAND;
  if (source.kind === "unnamed") return UNNAMED;
  const { path } = source;
  const reason = isSent(segment)
    ? "the redirected file is on the far side of another ssh"
    : unreadable(path, segment);
  return withoutKeyMarkers(
    reason === undefined
      ? await readFile(path, segment.directory, "once")
      : { source: "file", path, status: "unavailable", reason },
  );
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

/** The most characters the entry of `evidence` takes in the list. */
function sizeOf(call: number, evidence: StdinEvidence): number {
  return evidenceJson([entryOf(call, evidence)]).length;
}

/** The evidence, with its content cut where it takes more than `room`
 *  characters. `undefined` when it does not fit. */
function fitted(
  source: StdinEvidence,
  { call: { number: call }, times }: CallSource,
  room: number,
): StdinEvidence | undefined {
  const counted = times === 1 ? {} : { times };
  let evidence: StdinEvidence = { ...source, ...counted };
  if (source.path === undefined || source.content === undefined)
    return sizeOf(call, evidence) <= room ? evidence : undefined;
  const bytes = Buffer.from(source.content);
  let limit = bytes.length;
  for (let cuts = 0; cuts <= MAX_CUTS; cuts += 1) {
    const size = sizeOf(call, evidence);
    if (size <= room) return evidence;
    // JSON escapes make the evidence longer than the text.
    limit = Math.floor(Math.min(limit - (size - room), (limit * room) / size));
    if (limit < 1) return;
    const total = Math.max(source.size ?? 0, bytes.length);
    evidence = {
      ...contentEvidence(
        source.path,
        bytes.subarray(0, limit),
        limit,
        total,
        limit,
      ),
      ...counted,
    };
  }
  return;
}
