import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
import { physicalPath } from "./protected-config-reach.ts";
import { textReaches } from "./protected-config-text.ts";
import { reviewerLocationTargets } from "./reviewer-location-targets.ts";
import { joinContinuedLines } from "./shell-path-words.ts";
import { within } from "./shell-pattern-segments.ts";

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
// Files OpenCode reads from its config directory. One may be a link into a
// dotfiles repository, which then holds the real file outside the directory.
const LINKED_ENTRIES = [
  "permission-reviewer.jsonc",
  "opencode.json",
  "opencode.jsonc",
  "config.json",
  "tui.json",
  "plugin",
  "plugins",
];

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
): boolean {
  if (READ_ONLY_PERMISSIONS.has(request.permission)) return false;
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
  if (
    texts.some(
      (text) =>
        namesProtectedConfig(unquoted(text), protectedDirs) ||
        protectedPaths.has(expandHome(text)),
    )
  ) {
    return true;
  }
  const targets = reachTargets(protectedPaths);
  const bases = baseDirectories(request, directories);
  return texts.some((text) => textReaches(text, bases, targets));
}

/** The protected directory in its stated and physical forms, OpenCode's own
 *  config directory, the real location of each linked entry that lives
 *  outside it, and what a reviewer session loads from its location. */
function reachTargets(protectedPaths: Set<string>): string[] {
  const targets = new Set<string>();
  for (const path of protectedPaths) targets.add(dirname(path));
  targets.add(join(homedir(), CONFIG_DIR_SUFFIX));
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg && isAbsolute(xdg)) targets.add(join(xdg, "opencode"));
  for (const directory of [...targets]) targets.add(physicalPath(directory));
  const directories = [...targets];
  for (const directory of directories) {
    for (const name of LINKED_ENTRIES) {
      const real = physicalPath(join(directory, name));
      if (!directories.some((known) => within(real, known))) targets.add(real);
    }
  }
  for (const path of reviewerLocationTargets()) targets.add(path);
  for (const path of protectedPaths) targets.add(path);
  return [...targets];
}

function baseDirectories(
  request: PermissionRequest,
  directories: readonly string[],
): string[] {
  const toolInput = asObjectLike(request.metadata.toolInput);
  const found = [...directories];
  for (const value of [request.metadata.workdir, toolInput?.workdir]) {
    if (typeof value !== "string" || value === "") continue;
    found.push(value);
    if (isAbsolute(value)) continue;
    for (const directory of directories) {
      if (isAbsolute(directory)) found.push(resolve(directory, value));
    }
  }
  return [
    ...new Set(found.filter((base) => base.length > 0 && isAbsolute(base))),
  ];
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
