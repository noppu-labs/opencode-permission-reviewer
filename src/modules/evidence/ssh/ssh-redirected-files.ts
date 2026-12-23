// The files redirected into the ssh calls of a command (`ssh h bash < p.sh`): what is found at each path on this machine. No file is opened.

import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { evidenceJson } from "../../../utils/evidence-json.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import {
  approvedEvidenceRoots,
  resolvedPathBlock,
  SENSITIVE_PATH,
} from "../files/evidence-path-policy.ts";
import {
  type EvidenceSourcePath,
  evidenceSourcePath,
} from "../files/evidence-source-path.ts";
import { isMissingFile } from "../files/file-evidence.ts";
import type { EvidenceScope } from "../providers/provider.ts";
import {
  addedFolders,
  directoryWords,
  PLAIN_PATH,
  shownPath,
} from "./ssh-shown-path.ts";

/** The room of the list in the evidence, on top of all other limits. */
export const REDIRECTED_FILES_CHARS = 2_000;
/** Paths looked up for one request. */
const MAX_FILES = 32;
/** The redaction of a private key runs over several strings, so with a marker
 *  in the command no path is listed. */
const KEY_MARKER = /-----(?:BEGIN|END) [A-Z ]*PRIVATE KEY/;
const NOTE =
  "Files that the command redirects into the ssh calls above. call: the place of the ssh in that list, from 1. status: what is at the path on this machine now. The content is not shown. Which file an ssh gets, if any, depends on the shell and on the machine where it runs.";

/** The shell opens these itself, or they belong to the process that asks. */
const DEVICE_PATH = /^\/+(?:dev|proc)(?:\/|$)/i;
const NOT_PLAIN = "not one plain path";
const DEVICE: PathState = { status: "unresolved", reason: NOT_PLAIN };

export interface RedirectedFile {
  path: string;
  status: "present" | "missing" | "blocked" | "unavailable" | "unresolved";
  reason?: string;
}

type PathState = Omit<RedirectedFile, "path">;

export interface RedirectedPath {
  /** The place of the ssh among the records, from 1. */
  call: number;
  path: string;
  segment: ShellCommandSegmentWithDirectory;
}

export interface RedirectedSection {
  /** Follows the records. Empty without a redirected file. */
  text: string;
  /** The listed files by the number of their call. */
  audit: ReadonlyMap<number, { redirectedFiles: RedirectedFile[] }>;
}

interface ListedFile {
  call: number;
  file: RedirectedFile;
}

/** The files that fit, and the number of the others. */
export async function redirectedSection(
  paths: readonly RedirectedPath[],
  segments: readonly ShellCommandSegmentWithDirectory[],
  command: string,
  scope: EvidenceScope,
): Promise<RedirectedSection> {
  const found = KEY_MARKER.test(command)
    ? []
    : await lookUpAll(paths, directoryWords(segments), scope);
  const room = REDIRECTED_FILES_CHARS - notListed(paths.length).length;
  let text = `\nSSH_REDIRECTED_FILES\n${NOTE}`;
  let shown = 0;
  for (const { call, file } of found) {
    const entry = `\n${evidenceJson({ call, ...file })}`;
    if (text.length + entry.length > room) break;
    text += entry;
    shown += 1;
  }
  return {
    text: (shown === 0 ? "" : text) + notListed(paths.length - shown),
    audit: auditOf(found.slice(0, shown)),
  };
}

function notListed(count: number): string {
  return count === 0
    ? ""
    : `\n<ssh_redirected_files_not_listed count="${count}" />`;
}

function auditOf(listed: readonly ListedFile[]): RedirectedSection["audit"] {
  const audit = new Map<number, { redirectedFiles: RedirectedFile[] }>();
  for (const { call, file } of listed) {
    const entry = audit.get(call) ?? { redirectedFiles: [] };
    entry.redirectedFiles.push(file);
    audit.set(call, entry);
  }
  return audit;
}

async function lookUpAll(
  paths: readonly RedirectedPath[],
  words: string,
  { directory, worktree }: EvidenceScope,
): Promise<ListedFile[]> {
  if (paths.length === 0) return [];
  const roots = await approvedEvidenceRoots(directory, worktree);
  const foldersOf = (segment: ShellCommandSegmentWithDirectory): string =>
    segment.directory === undefined
      ? words
      : addedFolders(segment.directory, directory);
  return Promise.all(
    paths.slice(0, MAX_FILES).map(async ({ call, path, segment }) => ({
      call,
      file: await lookUp(path, segment, foldersOf(segment), roots),
    })),
  );
}

async function lookUp(
  path: string,
  { directory, directoryReason }: ShellCommandSegmentWithDirectory,
  folders: string,
  roots: string[],
): Promise<RedirectedFile> {
  const written = `${folders}/${path}`;
  const reason =
    !PLAIN_PATH.test(path) || DEVICE_PATH.test(path)
      ? NOT_PLAIN
      : !isAbsolute(path) && directoryReason;
  if (reason)
    return { path: shownPath(written, path), status: "unresolved", reason };
  const from = directory ?? "/";
  const source = await evidenceSourcePath(from, path);
  const state = await statusOf(source, resolve(from, path), roots);
  return { path: shownPath(written, source.name), ...state };
}

async function statusOf(
  { opened = "", problem }: EvidenceSourcePath,
  asText: string,
  roots: string[],
): Promise<PathState> {
  if ([asText, opened].some((path) => SENSITIVE_PATH.test(path)))
    return { status: "blocked", reason: "sensitive path" };
  if (DEVICE_PATH.test(asText)) return DEVICE;
  if (problem !== undefined) return notFound(problem);
  try {
    // The folder alone tells for a descriptor that is not open here.
    if (DEVICE_PATH.test(await realpath(dirname(opened)))) return DEVICE;
    const actual = await realpath(opened);
    if (DEVICE_PATH.test(actual)) return DEVICE;
    const reason = resolvedPathBlock(
      actual,
      roots,
      "outside approved enrichment roots",
    );
    if (reason !== undefined) return { status: "blocked", reason };
    return (await stat(actual)).isFile()
      ? { status: "present" }
      : { status: "unavailable", reason: "not a regular file" };
  } catch (error) {
    return notFound(error instanceof Error ? error.message : "");
  }
}

/** Only the code of the error is kept: its text names the path. */
function notFound(problem: string): PathState {
  const code = /^E[A-Z0-9]+/.exec(problem)?.[0] ?? "";
  const reason = `lookup failed: ${code}`;
  const file = { source: "file", path: "", status: "unavailable" } as const;
  return isMissingFile({ ...file, reason })
    ? { status: "missing" }
    : { status: "unavailable", reason };
}
