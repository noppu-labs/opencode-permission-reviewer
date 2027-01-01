// The temporary folders that may qualify as evidence roots.

import { lstat, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { isWithin } from "../../../utils/is-within.ts";

const OPENCODE = "opencode";
const FIXED_TEMPORARY_FOLDER = "/tmp/opencode"; // NOSONAR(S5443) only a path string for the approved-root check: it is lstat-ed and must be an owned, non-writable directory; nothing is created or written there

const XDG_BASES = [
  ["XDG_DATA_HOME", join(".local", "share")],
  ["XDG_CACHE_HOME", ".cache"],
  ["XDG_CONFIG_HOME", ".config"],
  ["XDG_STATE_HOME", join(".local", "state")],
] as const;

/** `/tmp/opencode` and OpenCode's own temp folder, without repeats or
 *  non-absolute paths. */
export function temporaryFolders(): string[] {
  const folders = [FIXED_TEMPORARY_FOLDER, join(tmpdir(), OPENCODE)].filter(
    (folder) => isAbsolute(folder),
  );
  return [...new Set(folders)];
}

async function realOrWritten(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

async function openCodeFolders(homeDirectory: string): Promise<string[]> {
  const folders = XDG_BASES.map(([variable, fallback]) => {
    const base =
      process.env[variable] ||
      (homeDirectory ? join(homeDirectory, fallback) : undefined);
    return base === undefined ? undefined : join(base, OPENCODE);
  }).filter((folder): folder is string => folder !== undefined);
  const configDirectory = process.env.OPENCODE_CONFIG_DIR;
  if (configDirectory) folders.push(configDirectory);
  return Promise.all(folders.map(realOrWritten));
}

/** The temp area qualifies as an evidence root only when it is exactly the
 *  directory it claims to be: a real directory (a symlink at the folder itself
 *  would quietly make whatever it points to readable), owned by the current
 *  user, and not group- or world-writable (anyone could otherwise plant or
 *  replace the files enrichment reads). Links above the folder are followed,
 *  so the returned path can differ from `path`. Anything else, including
 *  absence, drops the root: enrichment simply cannot use it, which fails
 *  closed. OpenCode's own data, cache, config and state folders, its
 *  `OPENCODE_CONFIG_DIR` folder, and folders that contain or lie inside one of
 *  them are never temp areas. */
export async function temporaryEvidenceRoot(
  path: string,
  homeDirectory: string = homedir(),
): Promise<string | undefined> {
  try {
    const real = join(await realpath(dirname(path)), basename(path));
    const info = await lstat(real);
    if (info.isSymbolicLink() || !info.isDirectory()) return undefined;
    if (typeof process.getuid === "function") {
      const uid = process.getuid();
      if (typeof info.uid === "number" && info.uid !== uid) return undefined;
    }
    if (info.mode & 0o022) return undefined;
    const ownFolders = await openCodeFolders(homeDirectory);
    if (
      ownFolders.some(
        (folder) => isWithin(real, folder) || isWithin(folder, real),
      )
    )
      return undefined;
    return real;
  } catch {
    return undefined;
  }
}
