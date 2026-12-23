import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import { baseDirectories } from "./protected-config-bases.ts";
import { editsElsewhere } from "./protected-config-edits.ts";
import {
  CONFIG_DIR_SUFFIX,
  configDirectories,
  expandHome,
  protectedDirectories,
  protectedPathForms,
  reachTargets,
} from "./protected-config-targets.ts";
import { textReaches } from "./protected-config-text.ts";
import { relativeWritesReach } from "./protected-config-writes.ts";
import { joinContinuedLines } from "./shell-path-words.ts";

export const PROTECTED_CONFIG_REASON =
  "This request touches the permission reviewer's global config, which controls the emergency brake. Only you can approve it.";

const READ_ONLY_PERMISSIONS = new Set([
  "read",
  "glob",
  "grep",
  "list",
  "websearch",
]);
const WEB_ADDRESS = /^https?:\/\//i;
const CONFIG_FILE_NAME = "permission-reviewer.json";
const CONFIG_FILE_STEM = "reviewer.js";
const XDG_CONFIG_HOME = "xdg_config_home";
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
/** Whether a non-read request names the reviewer's global config or its
 *  directory, directly or through a command or argument that merely mentions
 *  it. A `bash` command that only reads the file is routed to the user as
 *  well; that cost is accepted because the command text cannot be trusted to
 *  tell the two apart. Text matching cannot be complete: whatever it misses is
 *  still reviewed by the reviewer model. */
export function touchesProtectedConfig(
  request: PermissionRequest,
  protectedPath: string,
  directories: readonly string[] = [],
  parsed?: ParsedCommand,
): boolean {
  if (changesNoFile(request)) return false;
  const protectedPaths = protectedPathForms(protectedPath);
  const protectedDirs = protectedDirectories(protectedPaths);
  const texts = [
    ...new Set(
      candidateStrings(request).flatMap((text) => [
        text,
        joinContinuedLines(text),
      ]),
    ),
  ];
  const targets = reachTargets(protectedPaths);
  const elsewhere = editsElsewhere(request, {
    targets,
    directories: configDirectories(protectedPaths),
  });
  if (
    texts.some(
      (text) =>
        (namesProtectedConfig(unquoted(text), protectedDirs) ||
          protectedPaths.has(expandHome(text))) &&
        !elsewhere(text),
    )
  ) {
    return true;
  }
  const bases = baseDirectories(request, directories);
  const command = request.permission === "bash";
  return (
    texts.some((text) => textReaches(text, bases, targets, command)) ||
    relativeWritesReach(request, targets, directories, parsed)
  );
}

/** A tool that only reads, or that only reads from the web. */
function changesNoFile({ permission, patterns }: PermissionRequest): boolean {
  return (
    READ_ONLY_PERMISSIONS.has(permission) ||
    (permission === "webfetch" &&
      patterns.length > 0 &&
      patterns.every((pattern) => WEB_ADDRESS.test(pattern)))
  );
}

function unquoted(text: string): string {
  return text.replace(/['"\\]/g, "").toLowerCase();
}

function namesProtectedConfig(text: string, directories: string[]): boolean {
  return (
    text.includes(CONFIG_FILE_NAME) ||
    text.includes(CONFIG_FILE_STEM) ||
    text.includes(CONFIG_DIR_SUFFIX) ||
    text.includes(XDG_CONFIG_HOME) ||
    BARE_CONFIG_DIR.test(text) ||
    directories.some((directory) => text.includes(directory))
  );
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
