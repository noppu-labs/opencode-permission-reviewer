// The evidence for what redirections give the ssh calls of a command (`ssh h bash < p.sh`): entries after the records, within the room those leave.

import { isAbsolute } from "node:path";
import { UNRESOLVED_EXPANSION } from "../../analysis/git/git-execution-directory.ts";
import type { StdinRedirection } from "../../analysis/shell/shell-input-redirection.ts";
import { sentLines } from "../../analysis/ssh/ssh-heredoc-lines.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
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
    const { call, times } = one;
    const found =
      shown < MAX_SOURCES && left > MIN_SOURCE_CHARS
        ? // biome-ignore lint/performance/noAwaitInLoops: a file is opened only when the ones before it left room
          await sourceEvidence(one.source, call, readFile, isSent)
        : undefined;
    held ||= mayHoldPrivateKey(found);
    const fitted =
      found &&
      fittedEntry(
        call.number,
        {
          ...(held ? withoutContent(found) : found),
          ...(times === 1 ? {} : { times }),
        },
        left,
      );
    if (fitted === undefined) {
      notShown = pending
        .slice(shown)
        .reduce((sum, next) => sum + next.times, 0);
      call.notShown = notShown;
      break;
    }
    left = fitted.left;
    call.redirected.push(fitted.entry);
  }
  if (held) holdBackShown(pending);
  return notShown;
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

async function sourceEvidence(
  source: Source,
  { segment, line }: SshCallEvidence,
  readFile: StdinFileReader,
  isSent: ReturnType<typeof sentLines>,
): Promise<StdinEvidence> {
  if (source === "not-the-command") return NOT_THE_COMMAND;
  if (source.kind === "unnamed") return UNNAMED;
  const { path } = source;
  const reason = isSent(line())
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
    ? directoryReason
    : undefined;
}
