// Whether a file tool's request, whose paths are plain file names, writes outside the protected config.

import { statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
import { projectConfigPath } from "../../config/services/loader.ts";
import { linkTargetsIn } from "./protected-config-links.ts";
import { listedPlaces } from "./protected-config-listed.ts";
import { physicalPath, reachesTarget } from "./protected-config-reach.ts";
import { fold } from "./shell-pattern-segments.ts";

const PROJECT_CONFIG = /\/\.opencode\/permission-reviewer\.json[^/]*$/i;
const LEADING_STEPS = /^(?:\.\.?\/)+/;
/** Different paths one request may have looked up. */
const MAX_LOOKUPS = 100;

/** Files and directories that must not change. */
export interface ProtectedPlaces {
  targets: readonly string[];
  /** Those that count only when a name in the request matched. Undefined when
   *  they cannot be told. */
  named: () => readonly string[] | undefined;
}

/** OpenCode takes a relative path in its variables from its own directory. */
const statedPath = (value: string | undefined): string | undefined =>
  value === undefined || value === "" ? undefined : resolve(value);

/** The project's reviewer config, the places that OpenCode's variables name,
 *  and the files that the config files in all of these and in `targets` list.
 *  Undefined when a config file cannot be read. */
export function namedPlaces(
  directories: readonly string[],
  targets: readonly string[],
): readonly string[] | undefined {
  const config = statedPath(process.env.OPENCODE_CONFIG);
  const folder = statedPath(process.env.OPENCODE_CONFIG_DIR);
  const stated = [config, folder].filter((path) => path !== undefined);
  const projects = directories.filter((path) => isAbsolute(path));
  const listed = listedPlaces({
    places: folder === undefined ? targets : [...targets, folder],
    stated: config,
    sessions: [...new Set(projects)],
  });
  if (listed === undefined) return undefined;
  const places = [...projects.map(projectConfigPath), ...stated, ...listed];
  return [...new Set(places.flatMap((path) => [path, physicalPath(path)]))];
}

/** V2 expands a leading `~` in a path and nothing else. V1 does not. */
function hostPath(path: string): string {
  return /^~(?:\/|$)/.test(path) ? join(homedir(), path.slice(1)) : path;
}

/** The full paths a file tool's request states: V1's `filepath` and `files`
 *  entries, and the path in V2's tool input. A patch joins the names of its
 *  files in `filepath`, so that is a path only without `files`. */
function statedPaths({ metadata }: PermissionRequest): string[] {
  const input = asObjectLike(metadata.toolInput);
  const files = Array.isArray(metadata.files) ? metadata.files : [];
  const values = [
    files.length === 0 ? metadata.filepath : undefined,
    input?.path,
    input?.filePath,
    ...files.flatMap((entry) => {
      const file = asObjectLike(entry);
      return [file?.filePath, file?.movePath];
    }),
  ];
  return values
    .filter((value): value is string => typeof value === "string")
    .map(hostPath)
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

interface AllPlaces {
  places: readonly string[];
  /** Where the links in `places` lead, in lower case. */
  links: ReadonlySet<string>;
}

/** Undefined when the places or their links cannot be read in full. */
function allPlaces({ targets, named }: ProtectedPlaces): AllPlaces | undefined {
  const more = named();
  if (more === undefined) return undefined;
  const places = [...targets, ...more];
  const links = linkTargetsIn(places);
  return links && { places, links: new Set(links.map(fold)) };
}

/** Whether `path` is one of `places`, which may be many, or below one. */
function isAmong(path: string, places: ReadonlySet<string>): boolean {
  let at = fold(path);
  while (!places.has(at)) {
    if (dirname(at) === at) return false;
    at = dirname(at);
  }
  return true;
}

function isOutside(path: string, { places, links }: AllPlaces): boolean {
  const resolved = resolve(path);
  const forms = [resolved, ...[...new Set([resolved, path])].map(physicalPath)];
  return (
    !forms.some((form) => isAmong(form, links) || PROJECT_CONFIG.test(form)) &&
    !reachesTarget(path, [], places) &&
    !hasOtherNames(path)
  );
}

/** Tells whether a full path is outside the protected places, looked up on
 *  disk. Those places are read once, when first needed. False when they cannot
 *  be read in full, or after too many different paths. */
export function outsideOf(places: ProtectedPlaces): (path: string) => boolean {
  const answers = new Map<string, boolean>();
  let all: AllPlaces | undefined | null = null;
  const look = (path: string): boolean => {
    if (answers.size >= MAX_LOOKUPS) return false;
    if (all === null) all = allPlaces(places);
    return all !== undefined && isOutside(path, all);
  };
  return (path: string): boolean => {
    const known = answers.get(path);
    if (known !== undefined) return known;
    const answer = look(path);
    answers.set(path, answer);
    return answer;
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
    const path = hostPath(name);
    if (isAbsolute(path)) return outside(path);
    const end = `/${name.replace(LEADING_STEPS, "")}`;
    const paths = stated.filter((full) => full.endsWith(end));
    return paths.length > 0 && paths.every(outside);
  };
  // A patch joins its names with a comma, so each part must be elsewhere.
  return (text: string): boolean => text.split(", ").every(covered);
}
