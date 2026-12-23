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
  /** What to call the file: the path resolved as text when that is the same file, otherwise the
   *  path as given without its `.` and empty steps. */
  name: string;
}

/** A path to open, which holds no `..`, or why there is none. */
export type EvidenceSourcePath = SourceName &
  ({ opened: string; problem?: never } | { opened?: never; problem: string });

/**
 * `source` is opened from `directory`, whose names below its nearest existing folder count as
 * ordinary folders: an earlier part of the command may create them. A missing folder inside
 * `source` does not.
 */
export async function evidenceSourcePath(
  workingDirectory: string,
  workingSource: string,
): Promise<EvidenceSourcePath> {
  const { directory, source } = await fromExisting(
    workingDirectory,
    workingSource,
  );
  const path = isAbsolute(source) ? source : `${directory}/${source}`;
  let name = path.replaceAll(/\/(?:\.?\/)+/g, "/");
  let shown = path;
  try {
    const { opened, asText } = await followed(path);
    // A trailing slash asks for a folder.
    const folder = /\/\.?$/.test(path);
    if (asText) {
      name = opened;
      shown = folder ? `${opened}/` : opened;
    }
    if (folder) await requireFolder(opened);
    return { opened, name };
  } catch (error) {
    return { name, problem: problemAt(shown, error) };
  }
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
    // What cannot be looked up is left to the read, which reports why.
    return !(hasErrorCode(error, "ENOENT") || hasErrorCode(error, "ENOTDIR"));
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

/** Follows `path` step by step. A `..` is never handed to the file system: some runtimes remove it
 *  as text, with the link before it, inside `realpath` and `lstat`. */
async function followed(path: string): Promise<Reached> {
  const steps = path.split("/");
  const length = Buffer.byteLength(path);
  if (steps.includes("..") && length > MAX_PATH_LENGTH)
    throw new Error(TOO_LONG);
  let opened = isAbsolute(path) ? "/" : process.cwd();
  let asText = true;
  for (const step of steps) {
    if (step !== "..") {
      opened = resolve(opened, step);
      continue;
    }
    // biome-ignore lint/performance/noAwaitInLoops: each step starts from the folder the step before it reached
    const above = await parentOf(opened);
    asText &&= above === dirname(opened);
    opened = above;
  }
  // The place reached can have a shorter path than the one the system is given.
  if (!asText && length >= SYSTEM_PATH_LIMIT) throw new Error(TOO_LONG);
  return { opened, asText };
}

/** The folder above the one `folder` is or links to, under its path as text when that is the same. */
async function parentOf(folder: string): Promise<string> {
  const asText = dirname(folder);
  if ((await lstat(folder)).isDirectory()) return asText;
  const real = await realpath(folder);
  await requireFolder(real);
  const parent = dirname(real);
  return (await realpath(asText)) === parent ? asText : parent;
}

async function requireFolder(path: string): Promise<void> {
  if (!(await stat(path)).isDirectory())
    throw Object.assign(new Error("not a directory"), { code: "ENOTDIR" });
}

/** Why `path` cannot be opened, in the words of a failed read of it. */
function problemAt(path: string, error: unknown): string {
  if (hasErrorCode(error, "ENOENT"))
    return `ENOENT: no such file or directory, realpath '${path}'`;
  if (hasErrorCode(error, "ENOTDIR"))
    return `ENOTDIR: not a directory, realpath '${path}'`;
  return error instanceof Error ? error.message : String(error);
}
