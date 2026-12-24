import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import { statedShellWorkdir } from "../../evidence/files/shell-workdir.ts";
import { baseDirectories } from "./protected-config-bases.ts";
import { withoutBodies } from "./protected-config-bodies.ts";
import {
  editsElsewhere,
  namedPlaces,
  type ProtectedPlaces,
} from "./protected-config-edits.ts";
import { projectRoots, staysInside } from "./protected-config-folders.ts";
import { namedIn } from "./protected-config-names.ts";
import {
  commandOf,
  isReadingCommand,
  isReadingTool,
  type RequestContext,
} from "./protected-config-reads.ts";
import {
  expandHome,
  protectedDirectories,
  protectedPathForms,
  reachTargets,
} from "./protected-config-targets.ts";
import { temporaryFolder, textReaches } from "./protected-config-text.ts";
import { relativeWritesReach } from "./protected-config-writes.ts";
import { joinContinuedLines } from "./shell-path-words.ts";

export const PROTECTED_CONFIG_REASON =
  "This request may change the permission reviewer's global config or a file its reviewer sessions load, so only you can approve it.";

const PATH_KEYS = [
  "filepath",
  "filePath",
  "path",
  "filename",
  "movePath",
  "workdir",
];
const FILE_PATH_KEYS = ["filePath", "file", "movePath", "path"];
/** Why a request goes to the user, as a sentence, or undefined when it does
 *  not. For a command shown to only read, the text match does not count; the
 *  check of its write targets still does. A file tool's request for a file
 *  elsewhere on disk is not judged by the names in it, but a name that starts
 *  like a shell variable or a brace group can still match. Text matching cannot
 *  be complete: the reviewer model reviews what it misses. */
export function protectedConfigMatch(
  request: PermissionRequest,
  protectedPath: string,
  context: RequestContext,
): string | undefined {
  if (isReadingTool(request, context.tool)) return undefined;
  const protectedPaths = protectedPathForms(protectedPath);
  const targets = reachTargets(protectedPaths);
  const named = (): readonly string[] | undefined =>
    namedPlaces(context.directories, targets);
  const places = { targets, named };
  // The text first: a command that names nothing needs no look at the disk.
  const match = textMatch(request, protectedPaths, context, places);
  if (
    match !== undefined &&
    !isReadingCommand(request, context, places) &&
    !isMisread(request, context, targets)
  )
    return match;
  const { directories, parsed } = context;
  return relativeWritesReach(request, targets, directories, parsed)
    ? "It writes to one of those files."
    : undefined;
}

/** Whether an outside folder is asked for only because the host misread a `cd`;
 *  see `staysInside`. The command itself is asked for on its own. */
function isMisread(
  request: PermissionRequest,
  { directories, tool }: RequestContext,
  targets: readonly string[],
): boolean {
  const { permission, patterns, always } = request;
  if (permission !== "external_directory" || process.platform === "win32")
    return false;
  const command = commandOf(request, tool);
  const [session] = directories;
  if (command === undefined || !session) return false;
  const start = statedShellWorkdir(request, session);
  if (start === undefined) return false;
  const own = projectRoots(directories, targets);
  return staysInside([...patterns, ...always], command, start, own);
}

/** Whether a request goes to the user; see `protectedConfigMatch`. */
export function touchesProtectedConfig(
  request: PermissionRequest,
  protectedPath: string,
  directories: readonly string[] = [],
  parsed?: ParsedCommand,
  tool?: string,
): boolean {
  const context = { directories, parsed, tool };
  return protectedConfigMatch(request, protectedPath, context) !== undefined;
}

function textMatch(
  request: PermissionRequest,
  protectedPaths: ReadonlySet<string>,
  { directories, parsed }: RequestContext,
  places: ProtectedPlaces,
): string | undefined {
  const shell = shellStrings(request);
  const paths = pathStrings(request);
  const texts = withJoinedLines([...shell, ...paths]);
  const elsewhere = editsElsewhere(request, places);
  const protectedDirs = protectedDirectories(protectedPaths);
  for (const text of texts) {
    const name = protectedPaths.has(expandHome(text))
      ? "the config file"
      : namedIn(text, protectedDirs);
    if (name !== undefined && !elsewhere(text)) return `It names ${name}.`;
  }
  const bases = baseDirectories(request, directories);
  const command = request.permission === "bash";
  const shellText = shellTexts(request, parsed) ?? withJoinedLines(shell);
  const folder = temporaryFolder(shellText, parsed);
  return shellText.some((text) =>
    textReaches(text, bases, places.targets, command, folder),
  ) ||
    withJoinedLines(paths).some((text) =>
      textReaches(text, bases, places.targets, false, folder),
    )
    ? "A path, pattern or variable in it could be one of those files."
    : undefined;
}

const withJoinedLines = (texts: readonly string[]): string[] => [
  ...new Set(texts.flatMap((text) => [text, joinContinuedLines(text)])),
];

/** The shell text of a command's request with its here-documents left out,
 *  or undefined when all of it counts. The patterns that are pieces of the
 *  command add nothing to it. */
function shellTexts(
  request: PermissionRequest,
  parsed: ParsedCommand | undefined,
): string[] | undefined {
  const { command } = request.metadata;
  if (request.permission !== "bash" || typeof command !== "string")
    return undefined;
  const bare = withoutBodies(command, parsed);
  if (bare === undefined) return undefined;
  const isElsewhere = (pattern: string): boolean => !command.includes(pattern);
  return withJoinedLines([
    bare,
    ...request.patterns.filter(isElsewhere),
    ...request.always.filter(isElsewhere),
  ]);
}

/** The request's patterns, always and command, which are shell text for
 *  `bash`. */
function shellStrings(request: PermissionRequest): string[] {
  const found = [...request.patterns, ...request.always];
  pushStrings(found, request.metadata.command);
  return found;
}

/** The path fields of the request's metadata: the host's `filepath`, `path`,
 *  `movePath` and `workdir` keys, the same keys of V2's `toolInput`, and those
 *  of each entry of `files`. A diff, content, description or before/after text
 *  can say anything about the config without touching it, so none of them is
 *  read. */
function pathStrings(request: PermissionRequest): string[] {
  const found: string[] = [];
  const { metadata } = request;
  const toolInput = asObjectLike(metadata.toolInput);
  for (const key of PATH_KEYS) {
    pushStrings(found, metadata[key]);
    pushStrings(found, toolInput?.[key]);
  }
  const files = metadata.files;
  for (const entry of Array.isArray(files) ? files : []) {
    const file = asObjectLike(entry);
    for (const key of FILE_PATH_KEYS) pushStrings(found, file?.[key]);
  }
  return found;
}

function pushStrings(found: string[], value: unknown): void {
  if (typeof value === "string") found.push(value);
}
