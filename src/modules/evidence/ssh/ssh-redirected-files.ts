// The files redirected into the ssh calls of a command (`ssh h bash < p.sh`): what is found at each path on this machine. No file is opened.

import { realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { evidenceJson } from "../../../utils/evidence-json.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import { UNRESOLVED_EXPANSION } from "../../analysis/git/git-execution-directory.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import {
  approvedEvidenceRoots,
  resolvedPathBlock,
  SENSITIVE_PATH,
} from "../files/evidence-path-policy.ts";
import type { EvidenceScope } from "../providers/provider.ts";

/** Paths looked up for one request. */
const MAX_FILES = 32;
/** The other evidence of a request shares the total limit. */
const MAX_SECTION_CHARS = 4_000;
/** The redaction of a private key runs over several strings, so with a marker
 *  in the command no path is listed. */
const KEY_MARKER = /-----(?:BEGIN|END) [A-Z ]*PRIVATE KEY/;
const NOTE =
  "Files that the command redirects into the ssh calls above. The number in call is the place of the ssh in that list, from 1. The status says what was found at the path on this machine before the command runs. The content is not shown. Which file an ssh gets, if any, depends on the shell and on the machine where that ssh runs.";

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
  /** The listed files by the number of their call, without credentials in the
   *  paths. */
  audit: ReadonlyMap<number, { redirectedFiles: RedirectedFile[] }>;
}

interface ListedFile {
  call: number;
  file: RedirectedFile;
}

/** The section, with the files that fit in `room` characters and its own limit.
 *  A last line with the number of the others may come on top of that. */
export async function redirectedSection(
  paths: readonly RedirectedPath[],
  command: string,
  scope: EvidenceScope,
  room: number,
): Promise<RedirectedSection> {
  const heading = `\nSSH_REDIRECTED_FILES\n${NOTE}`;
  const limit = Math.min(room, MAX_SECTION_CHARS);
  const canList = limit > heading.length && !KEY_MARKER.test(command);
  const found = canList ? await lookUpAll(paths, scope) : [];
  let text = heading;
  let shown = 0;
  for (const { call, file } of found) {
    const entry = `\n${evidenceJson({ call, ...file })}`;
    if (text.length + entry.length > limit) break;
    text += entry;
    shown += 1;
  }
  const left = paths.length - shown;
  const counted =
    left === 0 ? "" : `\n<ssh_redirected_files_not_listed count="${left}" />`;
  return {
    text: (shown === 0 ? "" : text) + counted,
    audit: auditOf(found.slice(0, shown)),
  };
}

function auditOf(listed: readonly ListedFile[]): RedirectedSection["audit"] {
  const audit = new Map<number, { redirectedFiles: RedirectedFile[] }>();
  for (const { call, file } of listed) {
    const entry = audit.get(call) ?? { redirectedFiles: [] };
    // The path comes from the command, so it may hold a credential.
    entry.redirectedFiles.push({ ...file, path: redactSecrets(file.path) });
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
  if (UNRESOLVED_EXPANSION.test(path) || path.startsWith("~"))
    return { path, status: "unresolved", reason: "not one literal path" };
  if (directory === undefined && !isAbsolute(path))
    return { path, status: "unresolved", reason: directoryReason };
  const resolved = resolve(directory ?? "/", path);
  return { path: resolved, ...(await statusOf(resolved, roots)) };
}

async function statusOf(
  path: string,
  roots: string[],
): Promise<Omit<RedirectedFile, "path">> {
  if (SENSITIVE_PATH.test(path))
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
