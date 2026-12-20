// The directory each segment of one command runs in: certain, one of a few candidates, or unknown.
//
// A certain answer must never be wrong, so the answers come from these steps (the start check (f)
// runs first and the scan (e) after the walk):
//  (a) A lexical gate (directory-gate.ts): with no word anywhere that can move the shell (cd,
//      pushd, popd, eval, source, `.`, exec, trap, alias, enable, mapfile, readarray, fc, or an
//      expanded command word), every segment runs in the start directory. That is the fast path.
//  (b) Otherwise a walk over the segments (directory-walk.ts) follows and-or lists, pipelines,
//      subshells, braces, if, case, loops and `!`, and moves the directory set at cd, pushd and
//      popd. It treats every command not on its curated list as leaving the directory alone.
//  (c) A form the walk does not model poisons: every later segment is unknown. Poison inside a
//      subshell ends with the subshell.
//  (d) Keywords that do not match the constructs around them make every segment unknown.
//  (e) A scan independent of the walk (directory-scan.ts) makes every segment from the first
//      here-document, variable cd reads, computed name, disguised keyword or split expansion on
//      unknown.
//  (f) The start directory must be absolute and canonical (no symbolic link in it or above it);
//      the analysis does no filesystem access and takes it as given. A relative start is unknown.

import { isAbsolute, resolve } from "node:path";
import { shellBasename } from "../shell/shell-lexer.ts";
import type { DirectorySegment } from "./command-segments.ts";
import { mayMoveShell } from "./directory-gate.ts";
import { unknownFrom } from "./directory-scan.ts";
import {
  DirectorySpace,
  MAX_CANDIDATES,
  type Where,
} from "./directory-tracker.ts";
import { DirectoryWalk } from "./directory-walk.ts";

const UNRESOLVED = "working directory is unresolved";
const UNFLAGGED =
  "segments lack the lexer's flags, so the working directory is not tracked";
const STRUCTURE =
  "shell keywords do not match, so the working directory is not tracked";

export type CommandDirectory =
  | { kind: "certain"; directory: string }
  | { kind: "uncertain"; candidates: readonly string[]; reason: string }
  | { kind: "unknown"; reason: string };

/** Where the first command runs. `directory: undefined` means unknown, with `reason` (for example
 *  a stated workdir that does not exist). */
export interface StartDirectory {
  directory: string | undefined;
  reason?: string;
}

/** One entry per input segment, in order. `startingDirectory` must be absolute and canonical;
 *  undefined or relative => every entry is unknown. Build the segments with `directorySegment`
 *  (command-segments.ts). */
export function trackCommandDirectories(
  segments: ReadonlyArray<DirectorySegment>,
  startingDirectory: string | undefined,
): CommandDirectory[] {
  if (startingDirectory === undefined || !isAbsolute(startingDirectory))
    return segments.map(() => ({ kind: "unknown", reason: UNRESOLVED }));
  // A segment built by hand, without the lexer's flags, may hide what the flags would show.
  if (!segments.every(flagged))
    return segments.map(() => ({ kind: "unknown", reason: UNFLAGGED }));
  const start = resolve(startingDirectory);
  // Nothing can move the shell: every command runs where the first one does.
  if (!mayMoveShell(segments))
    return segments.map(() => ({ kind: "certain", directory: start }));
  const space = new DirectorySpace(start);
  const walk = new DirectoryWalk(space, space.at(start));
  const walked = segments.map(literalTildes);
  for (const index of walked.keys()) walk.visit(walked, index);
  walk.finish();
  if (walk.mismatch)
    return segments.map(() => ({ kind: "unknown", reason: STRUCTURE }));
  const hidden = unknownFrom(segments);
  return walk.results.map((where, index) =>
    hidden !== undefined && index >= hidden.index
      ? { kind: "unknown", reason: hidden.reason }
      : commandDirectory(where),
  );
}

/** The directories a classifier must try for a target: certain => [dir]; uncertain => candidates;
 *  unknown => [] (caller treats the target as possibly anywhere). */
export function directoryCandidates(
  where: CommandDirectory,
): readonly string[] {
  if (where.kind === "certain") return [where.directory];
  if (where.kind === "uncertain") return where.candidates;
  return [];
}

function commandDirectory(where: Where): CommandDirectory {
  const list = where.list;
  if (list?.length === 1 && list[0] !== undefined)
    return { kind: "certain", directory: list[0] };
  const reason = where.reason ?? UNRESOLVED;
  if (list !== undefined && list.length >= 2 && list.length <= MAX_CANDIDATES)
    return { kind: "uncertain", candidates: list, reason };
  return { kind: "unknown", reason };
}

function flagged(segment: DirectorySegment): boolean {
  return (
    typeof segment.heredoc === "boolean" &&
    typeof segment.redirected === "boolean" &&
    typeof segment.disguisedKeyword === "boolean" &&
    typeof segment.splitExpansion === "boolean" &&
    typeof segment.quotedTilde === "boolean"
  );
}

// A quoted `~` is a name: `./~` makes the walk resolve it as one.
function literalTildes(segment: DirectorySegment): DirectorySegment {
  if (!segment.quotedTilde) return segment;
  const tokens = segment.tokens.map((token) =>
    token.startsWith("~") ? `./${token}` : token,
  );
  return { ...segment, tokens };
}

interface DirectoryOptions {
  short: string;
  long: readonly string[];
}

const ALWAYS_ELSEWHERE = [
  "ssh",
  "chroot",
  "docker",
  "podman",
  "kubectl",
  "nsenter",
  "systemd-run",
  "su",
  "runuser",
  "pkexec",
];

/** The options that move a wrapper's command away from the shell's directory: short option
 *  letters, alone, clustered or with the value attached, and long options, also as a prefix
 *  (`--ch=/x`) or with `=value`. `"always"`: the command runs elsewhere whatever the options say,
 *  on a remote host, in a container or another root, or as another user's login (pkexec is
 *  read this way, the stricter reading). Among these,
 *  systemd-run, nsenter, docker and podman would also move it with `--working-directory`, `--root`
 *  or `-w`. */
const DIRECTORY_OPTIONS: ReadonlyMap<string, DirectoryOptions | "always"> =
  new Map<string, DirectoryOptions | "always">([
    ...ALWAYS_ELSEWHERE.map((wrapper) => [wrapper, "always"] as const),
    ["sudo", { short: "DiR", long: ["--chdir", "--login", "--chroot"] }],
    ["doas", { short: "Di", long: ["--chdir", "--login"] }],
    ["env", { short: "C", long: ["--chdir"] }],
    ["unshare", { short: "Rw", long: ["--root", "--wd"] }],
    ["run0", { short: "D", long: ["--chdir"] }],
  ]);

/** Whether `word` names a wrapper of `DIRECTORY_OPTIONS`, whose options may move what it
 *  runs. */
export function isDirectoryWrapper(word: string): boolean {
  return DIRECTORY_OPTIONS.has(shellBasename(word));
}

/** Whether the tokens before a peeled command name a wrapper that runs it somewhere other than
 *  the shell's directory (see `DIRECTORY_OPTIONS`). Any other wrapper (`nice`, `time`,
 *  `timeout`, `nohup`, plain `sudo`) leaves it alone. An option word is read after its wrapper
 *  whatever comes between, which may read a value as an option: the stricter answer. */
export function prefixChangesDirectory(prefix: ReadonlyArray<string>): boolean {
  const wrappers = new Set<DirectoryOptions>();
  for (const word of prefix) {
    const options = DIRECTORY_OPTIONS.get(shellBasename(word));
    if (options === "always") return true;
    if (options !== undefined) wrappers.add(options);
    else if ([...wrappers].some((wrapper) => movesWith(word, wrapper)))
      return true;
  }
  return false;
}

function movesWith(word: string, { short, long }: DirectoryOptions): boolean {
  if (word.startsWith("--")) {
    const name = word.split("=", 1)[0] ?? word;
    return name.length > 2 && long.some((option) => option.startsWith(name));
  }
  return (
    /^-[A-Za-z]/.test(word) &&
    [...short].some((letter) => word.slice(1).includes(letter))
  );
}
