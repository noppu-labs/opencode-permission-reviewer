// The path of an evidence file as the system opens it. The system follows a link before it takes
// the `..` after it, while path resolution as text drops both, so the two can name different files.

import { lstat, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { hasErrorCode } from "../../../utils/errno.ts";

/** The longest path whose steps are looked up. */
const MAX_PATH_LENGTH = 4096;
/** The path length from which the system refuses to open a path. */
const SYSTEM_PATH_LIMIT = process.platform === "darwin" ? 1024 : 4096;

const TOO_LONG = "ENAMETOOLONG: name too long";

interface SourceName {
  /** The path resolved as text when every `..` leads where the text says, with its end `/` when it
   *  asks for a folder and cannot be opened. Otherwise the path as given, without the `.` and empty
   *  steps before its end and any `..` taken off a folder that does not exist yet. */
  name: string;
}

/** A path to open, which holds no `..`, or why there is none. */
export type EvidenceSourcePath = SourceName &
  ({ opened: string; problem?: never } | { opened?: never; problem: string });

/** What a `..` after a name that leads to no folder does: it fails, or it drops the name as text
 *  does. */
export type NoFolder = "fails" | "dropped";

/** Windows takes a `..` off a path as text, before it follows a link. */
export function pathsAreText(): boolean {
  return process.platform === "win32";
}

/**
 * `workingSource` is opened from `workingDirectory`, whose names below its nearest existing folder
 * count as ordinary folders: an earlier part of the command may create them. A missing folder
 * inside `workingSource` does not, unless `noFolder` says so.
 */
export async function evidenceSourcePath(
  workingDirectory: string,
  workingSource: string,
  noFolder: NoFolder = "fails",
): Promise<EvidenceSourcePath> {
  if (pathsAreText()) {
    const opened = resolve(workingDirectory, workingSource);
    return { opened, name: opened };
  }
  const { directory, source } = await fromExisting(
    workingDirectory,
    workingSource,
  );
  const path = isAbsolute(source) ? source : `${directory}/${source}`;
  let name = path.replaceAll(/\/(?:\.?\/)+/g, "/");
  let shown = path;
  try {
    const { opened, asText } = await followed(path, noFolder);
    const folder = asksForFolder(path);
    if (asText) {
      shown = folder ? `${opened}/` : opened;
      name = shown;
    }
    if (folder) await requireFolder(opened);
    return { opened, name: asText ? opened : name };
  } catch (error) {
    return { name, problem: problemAt(shown, error) };
  }
}

/** Whether `path` ends in `/` or `/.`, so that the system opens it only when it is a folder. */
export function asksForFolder(path: string): boolean {
  return !pathsAreText() && /\/\.?$/.test(path);
}

/** The nearest folder at or above `directory` that exists. A link counts, wherever it leads. A
 *  directory given with a `..` is returned as it is. */
export async function nearestFolder(directory: string): Promise<string> {
  if (directory.split("/").includes("..")) return directory;
  let folder = directory;
  // biome-ignore lint/performance/noAwaitInLoops: one parent per step, and the first folder found ends the walk
  while (folder !== dirname(folder) && !(await isFolderOrLink(folder)))
    folder = dirname(folder);
  return folder;
}

async function isFolderOrLink(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    return info.isDirectory() || info.isSymbolicLink();
  } catch (error) {
    // Anything else that cannot be looked up counts as a folder, so the caller's own lookup of it
    // fails.
    return !(hasErrorCode(error, "ENOENT") || hasErrorCode(error, "ENOTDIR"));
  }
}

async function leadsToFolder(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    return !["ENOENT", "ENOTDIR", "ELOOP"].some((code) =>
      hasErrorCode(error, code),
    );
  }
}

/** The same path with each leading `..` of `source` taken off a folder of `directory` that does not
 *  exist yet. */
async function fromExisting(
  directory: string,
  source: string,
): Promise<{ directory: string; source: string }> {
  if (isAbsolute(source) || !/^(?:\.?\/)*\.\.(?:\/|$)/.test(source))
    return { directory, source };
  const folder = await nearestFolder(directory);
  const steps = source.split("/");
  let base = directory;
  let taken = 0;
  while (base !== folder && ["", ".", ".."].includes(steps[taken] ?? "end")) {
    if (steps[taken] === "..") base = dirname(base);
    taken += 1;
  }
  // `./` keeps what follows a doubled slash relative.
  return { directory: base, source: `./${steps.slice(taken).join("/")}` };
}

interface Reached {
  /** The place `path` leads to, without a `..`. */
  opened: string;
  /** Whether every `..` led where removing the name before it does. */
  asText: boolean;
}

/** Never hand a `..` to the file system: some runtimes remove it as text, with the link before it,
 *  inside `realpath`. */
async function followed(path: string, noFolder: NoFolder): Promise<Reached> {
  const steps = path.split("/");
  if (!steps.includes("..")) return { opened: resolve(path), asText: true };
  const length = Buffer.byteLength(path);
  if (length > MAX_PATH_LENGTH) throw new Error(TOO_LONG);
  let opened = isAbsolute(path) ? "/" : process.cwd();
  let asText = true;
  for (const step of steps.filter((name) => name !== "" && name !== ".")) {
    if (step !== "..") {
      opened += opened === "/" ? step : `/${step}`;
      continue;
    }
    // biome-ignore lint/performance/noAwaitInLoops: each step starts from the folder the step before it reached
    const above = await parentOf(opened, noFolder);
    asText &&= above === dirname(opened);
    opened = above;
  }
  // The place reached can have a shorter path than the one the system is given. A path that holds as
  // text is read all the same: it can only mean that file.
  if (!asText && length >= SYSTEM_PATH_LIMIT) throw new Error(TOO_LONG);
  return { opened, asText };
}

/** The folder above the one `folder` is or links to, under its path as text when that is the same. */
async function parentOf(folder: string, noFolder: NoFolder): Promise<string> {
  const asText = dirname(folder);
  if (noFolder === "dropped" && !(await leadsToFolder(folder))) return asText;
  if ((await lstat(folder)).isDirectory()) return asText;
  const real = await realpath(folder);
  await requireFolder(real);
  const parent = dirname(real);
  return (await realpath(asText)) === parent ? asText : parent;
}

async function requireFolder(path: string): Promise<void> {
  if (!(await stat(path)).isDirectory())
    throw new Error("ENOTDIR: not a directory");
}

/** The error names the step that failed, which can show where a link leads, so only its cause is
 *  kept. */
function problemAt(path: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const cause = /^E[A-Z0-9]+: [^,']+/.exec(message)?.[0];
  return `${cause ?? "the path cannot be followed"}, realpath '${path}'`;
}
