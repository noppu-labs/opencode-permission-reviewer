// The directory a shell tool call was asked to run in, as the evidence providers start from it.

import { realpath, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
import type { StartDirectory } from "../../analysis/walk/command-directories.ts";
import { isWithinRoot } from "./evidence-path-policy.ts";

const UNUSABLE_REASON = "the shell workdir is not an existing directory";

type StatedWorkdir =
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "path"; path: string };

/**
 * What the request states: `toolInput.workdir` first, then `metadata.workdir` (the two places the
 * protected-config check also reads). Absent or blank is none; a value that is not a string, or
 * contains NUL, is invalid.
 */
function stated(request: PermissionRequest): StatedWorkdir {
  const fromInput = asObjectLike(request.metadata.toolInput)?.workdir;
  const workdir =
    fromInput === undefined ? request.metadata.workdir : fromInput;
  if (workdir === undefined) return { kind: "none" };
  if (typeof workdir !== "string" || workdir.includes("\0"))
    return { kind: "invalid" };
  return workdir.trim() === ""
    ? { kind: "none" }
    : { kind: "path", path: workdir };
}

/**
 * The stated workdir resolved lexically against `directory`, with no I/O: `directory` when the
 * request states none, `undefined` for a value that is not a usable string.
 */
export function statedShellWorkdir(
  request: PermissionRequest,
  directory: string,
): string | undefined {
  const workdir = stated(request);
  if (workdir.kind === "none") return directory;
  return workdir.kind === "invalid"
    ? undefined
    : resolve(directory, workdir.path);
}

/**
 * Followed to its real path because package managers and the shell resolve it physically, and
 * the directory tracker needs a canonical start. With no workdir stated this is `directory`
 * unchanged; a stated one is always followed, even when it names `directory` itself. Undefined
 * unless it is an existing directory, so another directory's files are never reported as the
 * target. A real path outside the approved roots is still returned: reads stay blocked by the
 * evidence-root checks.
 */
export async function shellWorkdir(
  request: PermissionRequest,
  directory: string,
): Promise<string | undefined> {
  const workdir = stated(request);
  if (workdir.kind === "none") return directory;
  if (workdir.kind === "invalid") return undefined;
  try {
    const real = await realpath(resolve(directory, workdir.path));
    return (await stat(real)).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}

/** The one place a start directory is built from a request: with the reason when there is none. */
export async function startDirectoryFor(
  request: PermissionRequest,
  directory: string,
): Promise<StartDirectory> {
  const start = await shellWorkdir(request, directory);
  return start === undefined
    ? { directory: undefined, reason: UNUSABLE_REASON }
    : { directory: start };
}

/**
 * The start the capability analysis uses. The providers follow a stated workdir to its real
 * path, but the analysis compares write targets with the session directory and worktree as
 * they were given, so a start inside the real session or worktree root is expressed under that
 * root as given (`/tmp/x` for `/private/tmp/x`). An unknown start, one equal to the session
 * directory, and one outside both roots are returned unchanged, so a workdir that leaves the
 * workspace still classifies as external.
 */
export async function capabilityStartFor(
  start: StartDirectory,
  directory: string,
  worktree: string,
): Promise<StartDirectory> {
  const target = start.directory;
  if (target === undefined || target === directory) return start;
  const roots = [directory, worktree];
  const reals = await Promise.all(
    roots.map((root) => realpath(root).catch(() => root)),
  );
  const index = reals.findIndex((real) => isWithinRoot(target, real));
  const root = roots[index];
  const real = reals[index];
  return root === undefined || real === undefined
    ? start
    : { directory: join(root, relative(real, target)) };
}

/** The reason an unusable start carries, for a start that could not be computed in time. */
export const WORKDIR_LOOKUP_TIMEOUT_REASON =
  "the shell workdir lookup did not finish in time";
