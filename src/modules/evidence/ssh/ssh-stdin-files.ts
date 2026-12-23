// The files that may reach the stdin of the ssh calls of one request, each path read once: a relative one as resolved, an absolute one as written.

import { isAbsolute, resolve } from "node:path";
import {
  includeEvidenceFile,
  includeFileOnce,
} from "../files/evidence-file-reader.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import type { EvidenceScope } from "../providers/provider.ts";

/** Reads `path` as named in `directory`, or in the session's directory.
 *  `recheck` looks again for a missing file after a short wait, which only a
 *  denial needs. */
export type StdinFileReader = (
  path: string,
  directory: string | undefined,
  mode: "recheck" | "once",
) => Promise<FileEvidence>;

export function stdinFileReader(scope: EvidenceScope): StdinFileReader {
  const files = new Map<string, Promise<FileEvidence>>();
  return (path: string, from: string | undefined, mode: "recheck" | "once") => {
    const directory = from ?? scope.directory;
    const key = isAbsolute(path) ? path : resolve(directory, path);
    const read = mode === "recheck" ? includeEvidenceFile : includeFileOnce;
    const file =
      files.get(key) ??
      read(path, directory, scope.directory, scope.worktree, scope.maxChars);
    files.set(key, file);
    return file;
  };
}
