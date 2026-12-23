// The path of an evidence file as the system opens it. The system follows a link before it takes
// the `..` after it, while path resolution as text drops both, so the two can name different files.

import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { hasErrorCode } from "../../../utils/errno.ts";

/** Longer paths are refused by the system, so their steps are not looked up. */
const MAX_PATH_LENGTH = 4096;

export interface EvidenceSourcePath {
  /** What to open. Never normalised where that could change the file. */
  opened: string;
  /** What to call it: the path resolved as text when that is the same file, otherwise `opened`
   *  without its `.` and empty steps. */
  name: string;
}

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
  const opened = isAbsolute(source) ? source : `${directory}/${source}`;
  if (!(await climbsAsText(opened)))
    return { opened, name: opened.replaceAll(/\/(?:\.?\/)+/g, "/") };
  const name = resolve(directory, source);
  // A trailing slash asks for a folder, and `resolve` drops it.
  return { opened: /[^/]\/\.?$/.test(opened) ? `${name}/` : name, name };
}

/** The nearest folder at or above `directory` that exists. A link counts, wherever it leads. */
export async function nearestFolder(directory: string): Promise<string> {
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

/** Whether every `..` in `path` leads where removing the name before it does. */
async function climbsAsText(path: string): Promise<boolean> {
  const parts = path.split("/");
  if (!parts.includes("..")) return true;
  if (path.length > MAX_PATH_LENGTH) return false;
  let directory = "/";
  for (const part of parts) {
    if (part !== "..") directory = resolve(directory, part);
    // biome-ignore lint/performance/noAwaitInLoops: each step starts from the directory the step before it reached, and the first one that differs ends the walk
    else if (await parentIsAsText(directory)) directory = dirname(directory);
    else return false;
  }
  return true;
}

/** False too for a missing folder or a file, which the system cannot climb out of. */
async function parentIsAsText(directory: string): Promise<boolean> {
  try {
    const info = await lstat(directory);
    if (!info.isSymbolicLink()) return info.isDirectory();
    const [parent, asText] = await Promise.all([
      realpath(`${directory}/..`),
      realpath(dirname(directory)),
    ]);
    return parent === asText;
  } catch {
    return false;
  }
}
