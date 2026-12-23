// The evidence for what redirections give the ssh calls of a command (`ssh h bash < p.sh`): entries after the records, within the room those leave.

import { isAbsolute } from "node:path";
import { UNRESOLVED_EXPANSION } from "../../analysis/git/git-execution-directory.ts";
import type { StdinRedirection } from "../../analysis/shell/shell-input-redirection.ts";
import { sentLines } from "../../analysis/ssh/ssh-heredoc-lines.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import type { SshCallEvidence } from "./ssh-call-evidence.ts";
import {
  mayHoldPrivateKey,
  withoutContent,
  withoutKeyMarkers,
} from "./ssh-private-key.ts";
import { entryOf } from "./ssh-redirected-entries.ts";
import { fittedEntry } from "./ssh-redirected-fit.ts";
import type { StdinFileReader } from "./ssh-stdin-files.ts";
import type { StdinEvidence, UnresolvedStdin } from "./ssh-stdin-source.ts";

/** Redirected sources shown for one request. */
const MAX_SOURCES = 64;
/** Less than any source takes: with no more room than this, none is read. */
const MIN_SOURCE_CHARS = 100;
const FAR_SIDE = "the redirected file is on the far side of another ssh";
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
 *  first source that does not fit, the rest are only counted, and their files
 *  are opened only when one on the far side of another ssh came before. No
 *  content is shown with `holdBack`, or when one of the files opened may hold
 *  a private key. None is a ground for `deterministicDenial`. */
export async function addRedirected(
  pending: readonly CallSource[],
  command: string,
  readFile: StdinFileReader,
  { room, holdBack }: { room: number; holdBack: boolean },
): Promise<number> {
  const isSent = sentLines(command);
  let left = room;
  let held = holdBack;
  let farSide = false;
  let shown = 0;
  for (const one of pending.slice(0, MAX_SOURCES)) {
    if (left <= MIN_SOURCE_CHARS) break;
    // biome-ignore lint/performance/noAwaitInLoops: a file is opened only when the ones before it left room
    const found = await sourceEvidence(one, readFile, isSent);
    held ||= mayHoldPrivateKey(found.file);
    farSide ||= found.farSide;
    const fitted = fittedEntry(
      one.call.number,
      {
        ...(held ? withoutContent(found.listed) : found.listed),
        ...(one.times === 1 ? {} : { times: one.times }),
      },
      left,
    );
    if (fitted === undefined) break;
    left = fitted.left;
    one.call.redirected.push(fitted.entry);
    shown += 1;
  }
  if (farSide && !held)
    held = await anyHoldsKey(pending.slice(shown, MAX_SOURCES), readFile);
  if (held) holdBackShown(pending);
  return countNotShown(pending.slice(shown));
}

function countNotShown(rest: readonly CallSource[]): number {
  const [first] = rest;
  if (first === undefined) return 0;
  const count = rest.reduce((sum, { times }) => sum + times, 0);
  first.call.notShown = count;
  return count;
}

/** Looks at the files that are only counted. The entry of a file on the far
 *  side can be longer than that of a file here, and leave them no room. */
async function anyHoldsKey(
  rest: readonly CallSource[],
  readFile: StdinFileReader,
): Promise<boolean> {
  for (const one of rest) {
    // biome-ignore lint/performance/noAwaitInLoops: one file is open at a time
    if (mayHoldPrivateKey(await localFile(one, readFile))) return true;
  }
  return false;
}

/** Takes the content also from the files before the one that may hold a key.
 *  The room this frees is not used. */
function holdBackShown(pending: readonly CallSource[]): void {
  for (const { call } of pending.slice(0, MAX_SOURCES))
    call.redirected = call.redirected.map((entry) =>
      entryOf(call.number, withoutContent(entry)),
    );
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

interface FoundSource {
  /** What the evidence says of the source. */
  listed: StdinEvidence;
  /** The file of that name here, looked at for a private key. */
  file: StdinEvidence;
  farSide: boolean;
}

async function sourceEvidence(
  one: CallSource,
  readFile: StdinFileReader,
  isSent: ReturnType<typeof sentLines>,
): Promise<FoundSource> {
  const { source, call } = one;
  const file = await localFile(one, readFile);
  if (source === "not-the-command" || source.kind === "unnamed")
    return { listed: file, file, farSide: false };
  const farSide = isSent(call.line());
  const listed = farSide
    ? withoutKeyMarkers(unavailable(source.path, FAR_SIDE))
    : file;
  return { listed, file, farSide };
}

async function localFile(
  { source, call: { segment } }: CallSource,
  readFile: StdinFileReader,
): Promise<StdinEvidence> {
  if (source === "not-the-command") return NOT_THE_COMMAND;
  if (source.kind === "unnamed") return UNNAMED;
  const { path } = source;
  const reason = unreadable(path, segment);
  return withoutKeyMarkers(
    reason === undefined
      ? await readFile(path, segment.directory, "once")
      : unavailable(path, reason),
  );
}

const unavailable = (path: string, reason: string): FileEvidence => ({
  source: "file",
  path,
  status: "unavailable",
  reason,
});

/** Why the path cannot be looked up here. */
function unreadable(
  path: string,
  { directory, directoryReason }: ShellCommandSegmentWithDirectory,
): string | undefined {
  if (UNRESOLVED_EXPANSION.test(path) || path.startsWith("~"))
    return "the redirected file is not one literal path";
  return directory === undefined && !isAbsolute(path)
    ? directoryReason
    : undefined;
}
