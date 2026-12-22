// The evidence for what redirections give the ssh calls of a command (`ssh h bash < p.sh`), within the room the rest of the evidence leaves.

import { isAbsolute } from "node:path";
import { evidenceJson } from "../../../utils/evidence-json.ts";
import { REDACT } from "../../../utils/redact.ts";
import { UNRESOLVED_EXPANSION } from "../../analysis/git/git-execution-directory.ts";
import type { StdinRedirection } from "../../analysis/shell/shell-input-redirection.ts";
import { sentLines } from "../../analysis/ssh/ssh-heredoc-lines.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import { contentEvidence } from "../files/evidence-content.ts";
import { stdinSignals } from "../files/evidence-signals.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import type { SshCallEvidence } from "./ssh-call-evidence.ts";
import type { StdinFileReader } from "./ssh-stdin-files.ts";
import type { StdinEvidence, UnresolvedStdin } from "./ssh-stdin-source.ts";

/** Redirected sources shown for one request. */
const MAX_SOURCES = 64;
/** Less than any source takes: with no more room than this, none is read. */
const MIN_SOURCE_CHARS = 100;
/** Attempts to cut a file to the room left. */
const MAX_CUTS = 8;
/** The redaction of a private key runs from one marker to another or to the
 *  end of the evidence, so a marker in one file could hide the next record. */
const KEY_MARKER = /-----(?:BEGIN|END) [A-Z ]*PRIVATE KEY/g;

const UNNAMED: UnresolvedStdin = {
  status: "unresolved",
  reason: "the redirection into ssh does not name a file",
};
const NOT_THE_COMMAND: UnresolvedStdin = {
  status: "unresolved",
  reason:
    "input is redirected, but ssh may be an operand here, so the input was not read",
};

/** Sources shown, and redirections left out. */
export interface RedirectedCount {
  shown: number;
  notShown: number;
}

/** Adds the redirected sources to `calls` while they fit in `room`
 *  characters. After the first one that does not, no more files are opened
 *  and the rest are only counted. None is a ground for
 *  `deterministicDenial`. */
export async function addRedirected(
  calls: readonly SshCallEvidence[],
  command: string,
  readFile: StdinFileReader,
  room: number,
): Promise<RedirectedCount> {
  const pending = calls.flatMap(distinctSources);
  if (pending.length === 0) return { shown: 0, notShown: 0 };
  const isSent = sentLines(command);
  let left = room;
  for (const [shown, { call, source, times }] of pending.entries()) {
    const evidence =
      shown < MAX_SOURCES && left > MIN_SOURCE_CHARS
        ? fitted(
            // biome-ignore lint/performance/noAwaitInLoops: a file is opened only when the ones before it left room
            await sourceEvidence(source, call.segment, readFile, isSent),
            times,
            left,
          )
        : undefined;
    if (evidence === undefined) {
      const notShown = pending
        .slice(shown)
        .reduce((sum, one) => sum + one.times, 0);
      call.notShown = notShown;
      return { shown, notShown };
    }
    // A file is cut only to fill the room.
    left = evidence.status === "truncated" ? 0 : left - sizeOf(evidence);
    call.stdin.sources = [...call.stdin.sources, evidence];
  }
  return { shown: pending.length, notShown: 0 };
}

/** One source of a call, with the number of redirections that name it. */
interface CallSource {
  call: SshCallEvidence;
  source: Source;
  times: number;
}

type Source = Exclude<StdinRedirection, { kind: "text" }> | "not-the-command";

/** Each source once. Text is in the command itself. */
function distinctSources(call: SshCallEvidence): CallSource[] {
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

function withoutKeyMarkers(file: FileEvidence): FileEvidence {
  if (JSON.stringify(file).search(KEY_MARKER) < 0) return file;
  return {
    source: "file",
    path: file.path.replace(KEY_MARKER, REDACT("pem")),
    status: "blocked",
    reason: "private key marker",
  };
}

/** The most characters `evidence` adds to its record: itself, and the signals
 *  of its content, which repeat URLs of the text. */
function sizeOf(evidence: StdinEvidence): number {
  const signals =
    evidence.path === undefined ? undefined : stdinSignals([evidence]);
  return evidenceJson([{ stdinSignals: signals, otherStdin: [evidence] }])
    .length;
}

/** The evidence, with its content cut where it takes more than `room`
 *  characters. `undefined` when it does not fit. */
function fitted(
  source: StdinEvidence,
  times: number,
  room: number,
): StdinEvidence | undefined {
  const counted = times === 1 ? {} : { times };
  let evidence: StdinEvidence = { ...source, ...counted };
  if (source.path === undefined || source.content === undefined)
    return sizeOf(evidence) <= room ? evidence : undefined;
  const bytes = Buffer.from(source.content);
  let limit = bytes.length;
  for (let cuts = 0; cuts <= MAX_CUTS; cuts += 1) {
    const size = sizeOf(evidence);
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
