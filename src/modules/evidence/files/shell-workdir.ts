// The directory a shell tool call was asked to run in, as the evidence providers start from it.

import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { isRecord } from "../../../utils/is-record.ts";
import type { StartDirectory } from "../../analysis/walk/command-directories.ts";

const UNUSABLE_REASON = "the shell workdir is not an existing directory";

/** The `workdir` a request states, `undefined` when it states none (absent or blank), and `null` when the value is not a usable string. */
function workdirValue(request: PermissionRequest): string | null | undefined {
  const input = request.metadata.toolInput;
  if (!isRecord(input)) return undefined;
  const workdir = input.workdir;
  if (workdir === undefined) return undefined;
  if (typeof workdir !== "string" || workdir.includes("\0")) return null;
  return workdir.trim() === "" ? undefined : workdir;
}

/**
 * The stated workdir resolved lexically against `directory`, with no I/O: `directory` when the
 * request states none, `undefined` for a value that is not a usable string. Only
 * `toolInput.workdir` is read; `metadata.workdir` is deliberately ignored (the V1 host never
 * sends it).
 */
export function statedShellWorkdir(
  request: PermissionRequest,
  directory: string,
): string | undefined {
  const workdir = workdirValue(request);
  if (workdir === undefined) return directory;
  if (workdir === null) return undefined;
  return resolve(directory, workdir);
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
  if (workdirValue(request) === undefined) return directory;
  const resolved = statedShellWorkdir(request, directory);
  if (resolved === undefined) return undefined;
  try {
    const real = await realpath(resolved);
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
