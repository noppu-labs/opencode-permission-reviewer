import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import { baseDirectories } from "./protected-config-bases.ts";
import {
  editsElsewhere,
  namedPlaces,
  type ProtectedPlaces,
} from "./protected-config-edits.ts";
import {
  isReadingCommand,
  isReadingTool,
  type RequestContext,
} from "./protected-config-reads.ts";
import {
  CONFIG_DIR_SUFFIX,
  expandHome,
  protectedDirectories,
  protectedPathForms,
  reachTargets,
} from "./protected-config-targets.ts";
import { textReaches } from "./protected-config-text.ts";
import { relativeWritesReach } from "./protected-config-writes.ts";
import { joinContinuedLines } from "./shell-path-words.ts";

export const PROTECTED_CONFIG_REASON =
  "This request may change the permission reviewer's global config or a file its reviewer sessions load, so only you can approve it.";

/** Names that count wherever they are in a text. */
const PROTECTED_NAMES: readonly string[] = [
  "permission-reviewer.json",
  "reviewer.js",
  CONFIG_DIR_SUFFIX,
  "XDG_CONFIG_HOME",
];
const PATH_KEYS = [
  "filepath",
  "filePath",
  "path",
  "filename",
  "movePath",
  "workdir",
];
const FILE_PATH_KEYS = ["filePath", "file", "movePath", "path"];
// `.config` alone, or followed by `/` and anything but a name: `.config/`,
// `.config/*`, `.config/{a,b}`, `.config/$X`. `.config/git` and `.configure`
// do not match.
const BARE_CONFIG_DIR = /\.config(?![\w.-])(?!\/\w)/;
/** Why a request goes to the user, as a sentence, or undefined when it does
 *  not: it could change the reviewer's global config, its directory or what a
 *  reviewer session loads, by name, by path or by where it writes. A request
 *  that is shown to only read is left out, and so is a file tool's request for
 *  a file that is elsewhere on disk. A command whose effect the text does not
 *  show counts as a possible change when it as much as mentions the config.
 *  Text matching cannot be complete: whatever it misses is still reviewed by
 *  the reviewer model. */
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
  if (!isReadingCommand(request, context, places)) {
    const match = textMatch(request, protectedPaths, context, places);
    if (match !== undefined) return match;
  }
  const { directories, parsed } = context;
  return relativeWritesReach(request, targets, directories, parsed)
    ? "It writes to one of those files."
    : undefined;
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
  { directories }: RequestContext,
  places: ProtectedPlaces,
): string | undefined {
  const texts = [
    ...new Set(
      candidateStrings(request).flatMap((text) => [
        text,
        joinContinuedLines(text),
      ]),
    ),
  ];
  const elsewhere = editsElsewhere(request, places);
  const protectedDirs = protectedDirectories(protectedPaths);
  for (const text of texts) {
    const name = protectedPaths.has(expandHome(text))
      ? "the config file"
      : namedIn(unquoted(text), protectedDirs);
    if (name !== undefined && !elsewhere(text)) return `It names ${name}.`;
  }
  const bases = baseDirectories(request, directories);
  const command = request.permission === "bash";
  return texts.some((text) => textReaches(text, bases, places.targets, command))
    ? "A path, pattern or variable in it could be one of those files."
    : undefined;
}

function unquoted(text: string): string {
  return text.replace(/['"\\]/g, "").toLowerCase();
}

/** What `text`, in lower case, names of the config. */
function namedIn(text: string, directories: string[]): string | undefined {
  const name = PROTECTED_NAMES.find((known) =>
    text.includes(known.toLowerCase()),
  );
  if (name !== undefined) return `"${name}"`;
  if (BARE_CONFIG_DIR.test(text)) return '".config"';
  return directories.some((directory) => text.includes(directory))
    ? "the config directory"
    : undefined;
}

/** The request's patterns, the command and the path fields of its metadata:
 *  the host's `filepath`, `path`, `movePath` and `workdir` keys, the same keys
 *  of V2's `toolInput`, and those of each entry of `files`. A diff, content, description or before/after text can say
 *  anything about the config without touching it, so none of them is read. */
function candidateStrings(request: PermissionRequest): string[] {
  const found = [...request.patterns, ...request.always];
  const { metadata } = request;
  pushStrings(found, metadata.command);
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
