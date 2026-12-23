// The files redirected into the ssh calls of a command (`ssh h bash < p.sh`): what is found at each path on this machine. No file is opened.

import { realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { evidenceJson } from "../../../utils/evidence-json.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import {
  approvedEvidenceRoots,
  resolvedPathBlock,
  SENSITIVE_PATH,
} from "../files/evidence-path-policy.ts";
import type { EvidenceScope } from "../providers/provider.ts";

/** The room of the list in the evidence, on top of all other limits. */
export const REDIRECTED_FILES_CHARS = 2_000;
/** Paths looked up for one request. */
const MAX_FILES = 32;
/** The redaction of a private key runs over several strings, so with a marker
 *  in the command no path is listed. */
const KEY_MARKER = /-----(?:BEGIN|END) [A-Z ]*PRIVATE KEY/;
const NOTE =
  "Files that the command redirects into the ssh calls above. call: the place of the ssh in that list, from 1. status: what is at the path on this machine now. The content is not shown. Which file an ssh gets, if any, depends on the shell and on the machine where it runs.";

const PLAIN: string = String.raw`\p{L}\p{M}\p{N} ._\-/+=@%,:`;
/** A path that every shell takes as it is written. zsh reads a `=` at the
 *  start as the name of a command. */
const PLAIN_PATH = new RegExp(`^(?!=)[${PLAIN}]+$`, "u");
/** The shell opens these itself, or they belong to the process that asks. */
const DEVICE_PATH = /^\/+(?:dev|proc)\//i;
/** Text that is shown as written: a path that may hold globs, a `~` and
 *  variables by their name. */
const SHOWN_PATH = new RegExp(`^(?:[${PLAIN}~*?[\\]]|\\$\\w)+$`, "u");
/** A URL or an option: the text of a command, not of a path. */
const COMMAND_TEXT = /:\/|(?:^|[\s/])--?\w/;
const NOT_SHOWN = "<not shown>";

export interface RedirectedFile {
  path: string;
  status: "present" | "missing" | "blocked" | "unavailable" | "unresolved";
  reason?: string;
}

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
  command: string,
  scope: EvidenceScope,
): Promise<RedirectedSection> {
  const found = KEY_MARKER.test(command) ? [] : await lookUpAll(paths, scope);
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
  { directory, worktree }: EvidenceScope,
): Promise<ListedFile[]> {
  if (paths.length === 0) return [];
  const roots = await approvedEvidenceRoots(directory, worktree);
  return Promise.all(
    paths.slice(0, MAX_FILES).map(async ({ call, path, segment }) => ({
      call,
      file: await lookUp(path, segment, roots),
    })),
  );
}

async function lookUp(
  path: string,
  { directory, directoryReason }: ShellCommandSegmentWithDirectory,
  roots: string[],
): Promise<RedirectedFile> {
  const full =
    directory === undefined || isAbsolute(path) ? path : `${directory}/${path}`;
  const unresolved = (reason: string): RedirectedFile => ({
    path: shownPath(path, path),
    status: "unresolved",
    reason,
  });
  if (
    !PLAIN_PATH.test(path) ||
    DEVICE_PATH.test(path) ||
    DEVICE_PATH.test(resolve("/", full))
  )
    return unresolved("not one plain path");
  if (directoryReason !== undefined && !isAbsolute(path))
    return unresolved(directoryReason);
  return { path: shownPath(path, full), ...(await statusOf(full, roots)) };
}

/** `full` where it and the path as written hold nothing to redact. */
function shownPath(path: string, full: string): string {
  if (!SHOWN_PATH.test(path) || COMMAND_TEXT.test(path)) return NOT_SHOWN;
  const written = redactSecrets(path);
  return written === path &&
    !COMMAND_TEXT.test(full) &&
    redactSecrets(full) === full
    ? full
    : written;
}

/** `path` is not normalized: the system follows a link before a `..`. */
async function statusOf(
  path: string,
  roots: string[],
): Promise<Omit<RedirectedFile, "path">> {
  if (SENSITIVE_PATH.test(resolve(path)))
    return { status: "blocked", reason: "sensitive path" };
  try {
    const actual = await realpath(path);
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
    const code = error instanceof Error && "code" in error ? error.code : "";
    return code === "ENOENT"
      ? { status: "missing" }
      : { status: "unavailable", reason: `lookup failed: ${String(code)}` };
  }
}
