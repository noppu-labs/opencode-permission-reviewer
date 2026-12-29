// Where enrichment may read: the approved evidence roots, and the sensitive paths blocked inside
// them.

import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import {
  temporaryEvidenceRoot,
  temporaryFolders,
} from "./temporary-folders.ts";

export const SENSITIVE_PATH =
  /(?:^|\/)(?:\.env(?:\.|$)|\.ssh(?:\/|$)|\.aws(?:\/|$)|\.config\/(?:gh|gcloud)(?:\/|$)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$|credentials(?:\.json)?$|authorized_keys$|known_hosts$|\.npmrc$|\.pypirc$|\.netrc$)/i;

/** Whether `path` equals `root` or lives somewhere below it. */
export function isWithinRoot(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}${sep}`);
}

/** The only roots enrichment may read or inspect below: the session's
 *  initial directory, the workspace worktree, and the reviewer temp area.
 *  Directories tracked through a `cd` in the reviewed command are resolution
 *  bases, never roots: a command cannot mint the right to enrich from
 *  somewhere else. Roots are re-validated on every enrichment read, so a
 *  swapped path between two reads re-fails the check instead of widening
 *  scope mid-request. */
export async function approvedEvidenceRoots(
  rootDirectory: string,
  worktree?: string,
  temporaryPaths: readonly string[] = temporaryFolders(),
): Promise<string[]> {
  const [directoryRoot, worktreeRoot, temporaryRoots] = await Promise.all([
    realpath(rootDirectory).catch(() => resolve(rootDirectory)),
    worktree === undefined
      ? undefined
      : realpath(worktree).catch(() => resolve(worktree)),
    Promise.all(temporaryPaths.map((path) => temporaryEvidenceRoot(path))),
  ]);
  const roots = [
    directoryRoot,
    ...(worktreeRoot === undefined ? [] : [worktreeRoot]),
    ...temporaryRoots.filter((root): root is string => root !== undefined),
  ];
  return [...new Set(roots)];
}

/** Why a resolved path may not be read: outside every root, or sensitive. */
export function resolvedPathBlock(
  path: string,
  roots: string[],
  outsideReason: string,
): string | undefined {
  if (!roots.some((root) => isWithinRoot(path, root))) return outsideReason;
  if (SENSITIVE_PATH.test(path)) return "sensitive resolved path";
  return undefined;
}
