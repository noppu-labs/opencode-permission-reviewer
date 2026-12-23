// The path of an evidence file as the system opens it. The system follows a link before it takes
// the `..` after it, while path resolution as text drops both, so the two can name different files.

import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

/** Longer paths are refused by the system, so their steps are not looked up. */
const MAX_PATH_LENGTH = 4096;

export interface EvidenceSourcePath {
  /** What to open. Never normalised where that could change the file. */
  opened: string;
  /** What to call it: the path resolved as text when that is the same file, otherwise `opened`
   *  without its `.` and empty steps. */
  name: string;
}

export async function evidenceSourcePath(
  directory: string,
  source: string,
): Promise<EvidenceSourcePath> {
  const opened = isAbsolute(source) ? source : `${directory}/${source}`;
  if (!(await climbsAsText(opened)))
    return { opened, name: opened.replaceAll(/\/(?:\.?\/)+/g, "/") };
  const name = resolve(directory, source);
  // A trailing slash asks for a folder, and `resolve` drops it.
  return { opened: /[^/]\/\.?$/.test(opened) ? `${name}/` : name, name };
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
