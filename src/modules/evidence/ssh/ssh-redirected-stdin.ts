// The evidence for what redirections give the ssh calls of a command (`ssh h bash < p.sh`): entries after the records, within the room those leave.

import { isAbsolute } from "node:path";
import { UNRESOLVED_EXPANSION } from "../../analysis/git/git-execution-directory.ts";
import type { StdinRedirection } from "../../analysis/shell/shell-input-redirection.ts";
import { linesElsewhere } from "../../analysis/ssh/ssh-heredoc-lines.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import type { SshCallEvidence } from "./ssh-call-evidence.ts";
import {
  mayHoldPrivateKey,
  withoutContent,
  withoutKeyMarkers,
} from "./ssh-private-key.ts";
import { fittedEntry } from "./ssh-redirected-fit.ts";
import type { StdinFileReader } from "./ssh-stdin-files.ts";
import type { StdinEvidence, UnresolvedStdin } from "./ssh-stdin-source.ts";

/** Redirected sources opened and shown for one request. */
const MAX_SOURCES = 64;
/** Less than any source takes: with no more room than this, none is read. */
const MIN_SOURCE_CHARS = 100;
const ELSEWHERE =
  "the redirected file is on a heredoc line that may run elsewhere";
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
 *  characters, and returns the number of redirections left out. No content is
 *  shown with `holdBack`, or when one of the first `MAX_SOURCES` files may hold
 *  a private key. None is a ground for `deterministicDenial`. */
export async function addRedirected(
  pending: readonly CallSource[],
  command: string,
  readFile: StdinFileReader,
  { room, holdBack }: { room: number; holdBack: boolean },
): Promise<number> {
  if (room <= MIN_SOURCE_CHARS) return recordNotShown(pending);
  const found: FoundSource[] = [];
  const isElsewhere = linesElsewhere(command);
  for (const one of pending.slice(0, MAX_SOURCES)) {
    // biome-ignore lint/performance/noAwaitInLoops: one file is open at a time
    const source = await foundSource(one, readFile, isElsewhere);
    found.push(source);
  }
  const held = holdBack || found.some(({ file }) => mayHoldPrivateKey(file));
  let left = room;
  let shown = 0;
  for (const { call, times, listed } of found) {
    const source = held ? withoutContent(listed) : listed;
    const fitted = fittedEntry(
      call.number,
      { ...source, ...(times === 1 ? {} : { times }) },
      left,
    );
    if (fitted === undefined) break;
    left = fitted.left;
    call.redirected.push(fitted.entry);
    shown += 1;
  }
  return recordNotShown(pending.slice(shown));
}

/** Notes the number on the first call that has one of `rest`. */
function recordNotShown(rest: readonly CallSource[]): number {
  const [first] = rest;
  if (first === undefined) return 0;
  const count = rest.reduce((sum, { times }) => sum + times, 0);
  first.call.notShown = count;
  return count;
}

/** One source of a call, with the number of redirections that name it. */
export interface CallSource {
  call: SshCallEvidence;
  source: Source;
  times: number;
}

type Source = Exclude<StdinRedirection, { kind: "text" }> | "not-the-command";

/** Each source once, at its last place. Text is in the command itself. */
export function distinctSources(call: SshCallEvidence): CallSource[] {
  const sources = new Map<string, CallSource>();
  for (const redirection of call.stdinFrom) {
    if (redirection.kind === "text") continue;
    const source = call.isCommand ? redirection : "not-the-command";
    const key = JSON.stringify(source);
    const times = (sources.get(key)?.times ?? 0) + 1;
    sources.delete(key);
    sources.set(key, { call, source, times });
  }
  return [...sources.values()];
}

interface FoundSource extends CallSource {
  /** What the evidence says of the source. */
  listed: StdinEvidence;
  /** The file of that name here, looked at for a private key. */
  file: StdinEvidence;
}

async function foundSource(
  one: CallSource,
  readFile: StdinFileReader,
  isElsewhere: ReturnType<typeof linesElsewhere>,
): Promise<FoundSource> {
  const { source, call } = one;
  if (source === "not-the-command")
    return { ...one, listed: NOT_THE_COMMAND, file: NOT_THE_COMMAND };
  if (source.kind === "unnamed")
    return { ...one, listed: UNNAMED, file: UNNAMED };
  const { path } = source;
  const reason = unreadable(path, call.segment);
  const file = withoutKeyMarkers(
    reason === undefined
      ? await readFile(path, call.segment.directory, "once")
      : unavailable(path, reason),
  );
  const listed = isElsewhere(call.line())
    ? withoutKeyMarkers(unavailable(path, ELSEWHERE))
    : file;
  return { ...one, listed, file };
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
