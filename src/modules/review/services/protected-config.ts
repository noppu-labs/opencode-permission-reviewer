import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { asObjectLike } from "../../../utils/is-record.ts";

export const PROTECTED_CONFIG_REASON =
  "This request touches the permission reviewer's global config, which controls the emergency brake. Only you can approve it.";

const READ_ONLY_PERMISSIONS = new Set(["read", "glob", "grep", "list"]);
const CONFIG_FILE_NAME = "permission-reviewer.json";
const CONFIG_FILE_STEM = "reviewer.js";
const CONFIG_DIR_SUFFIX = ".config/opencode";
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
): boolean {
  if (READ_ONLY_PERMISSIONS.has(request.permission)) return false;
  const protectedPaths = protectedPathForms(protectedPath);
  const directories = protectedDirectories(protectedPaths);
  const resolvesThroughLinks = request.permission !== "bash";
  return candidateStrings(request).some(
    (text) =>
      namesProtectedConfig(unquoted(text), directories) ||
      protectedPaths.has(expandHome(text)) ||
      (resolvesThroughLinks && linksToProtected(text, protectedPaths)),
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

function linksToProtected(text: string, protectedPaths: Set<string>): boolean {
  if (!text.startsWith("/") && !text.startsWith("~")) return false;
  try {
    return protectedPaths.has(realpathSync(expandHome(text)));
  } catch {
    return false;
  }
}

function protectedPathForms(protectedPath: string): Set<string> {
  const forms = new Set([expandHome(protectedPath)]);
  try {
    forms.add(realpathSync(protectedPath));
  } catch {
    // A file that does not exist yet has no real path; the resolved form stands.
  }
  return forms;
}

function protectedDirectories(protectedPaths: Set<string>): string[] {
  const directories = new Set<string>();
  for (const path of protectedPaths) {
    const directory = dirname(path).toLowerCase();
    if (directory.length > 1) directories.add(directory);
  }
  return [...directories];
}

function expandHome(text: string): string {
  if (text === "~") return homedir();
  if (text.startsWith("~/")) return resolve(homedir(), text.slice(2));
  return resolve(text);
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
