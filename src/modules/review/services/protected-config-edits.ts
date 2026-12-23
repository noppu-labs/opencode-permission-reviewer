// Whether a file tool's request, whose paths are plain file names, writes outside the protected config.

import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
import { linkTargetsIn } from "./protected-config-links.ts";
import {
  expandStart,
  physicalPath,
  reachesTarget,
} from "./protected-config-reach.ts";

/** The reviewer's config of a project. */
const PROJECT_CONFIG = /\/\.opencode\/permission-reviewer\.json[^/]*$/i;
const LEADING_STEPS = /^(?:\.\.?\/)+/;

export interface ProtectedPlaces {
  /** Files and directories that must not change. */
  targets: readonly string[];
  /** The config directories, whose links are followed. */
  directories: readonly string[];
}

/** The full paths a file tool's request states: V1's `filepath` and `files`
 *  entries, and the path in V2's tool input. */
function statedPaths({ metadata }: PermissionRequest): string[] {
  const input = asObjectLike(metadata.toolInput);
  const files = Array.isArray(metadata.files) ? metadata.files : [];
  const values = [
    metadata.filepath,
    input?.path,
    input?.filePath,
    ...files.flatMap((entry) => {
      const file = asObjectLike(entry);
      return [file?.filePath, file?.movePath];
    }),
  ];
  return values
    .filter((value): value is string => typeof value === "string")
    .map(expandStart)
    .filter((path) => isAbsolute(path));
}

/** A file with a second name may be a protected file under another name. */
function hasOtherNames(path: string): boolean {
  try {
    return statSync(path).nlink > 1;
  } catch {
    return false;
  }
}

/** Tells whether a full path is outside the protected places, looked up on
 *  disk. The links of the config directories are read once, when first needed. */
export function outsideOf({
  targets,
  directories,
}: ProtectedPlaces): (path: string) => boolean {
  let places: readonly string[] | undefined | null = null;
  return (path: string): boolean => {
    if (places === null) places = linkTargetsIn(directories);
    return (
      places !== undefined &&
      !reachesTarget(path, [], [...targets, ...places]) &&
      !hasOtherNames(path) &&
      !PROJECT_CONFIG.test(path) &&
      !PROJECT_CONFIG.test(physicalPath(path))
    );
  };
}

/** Tells for a text of an `edit` request whether it names only files outside
 *  the protected places. A relative name, which the hosts give from the
 *  worktree or from a directory the request does not state, counts only when
 *  it is the end of a full path in the request. */
export function editsElsewhere(
  request: PermissionRequest,
  places: ProtectedPlaces,
): (text: string) => boolean {
  if (request.permission !== "edit") return () => false;
  const outside = outsideOf(places);
  const stated = statedPaths(request);
  const covered = (name: string): boolean => {
    const end = `/${name.replace(LEADING_STEPS, "")}`;
    const paths = stated.filter((path) => path.endsWith(end));
    return paths.length > 0 && paths.every(outside);
  };
  return (text: string): boolean => {
    const path = expandStart(text);
    // V1's patch tool joins its relative names with a comma.
    return isAbsolute(path) ? outside(path) : text.split(", ").every(covered);
  };
}
