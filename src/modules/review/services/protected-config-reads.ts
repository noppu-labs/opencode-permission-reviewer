// Requests that only read: they cannot change the protected config, whatever they name.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
import { parseCommand } from "../../analysis/capability/command-parser.ts";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import { readOnlyCommand } from "../../analysis/reads/read-only-command.ts";
import { outsideOf, type ProtectedPlaces } from "./protected-config-edits.ts";
import { expandStart, reachesTarget } from "./protected-config-reach.ts";

const READING_TOOLS: ReadonlySet<string> = new Set([
  "read",
  "glob",
  "grep",
  "list",
]);
const SHELL_TOOLS = new Set(["bash", "shell"]);
const WEB_ADDRESS = /^https?:\/\//i;
/** Longer commands are checked by what they name. */
const MAX_COMMAND = 16_384;

/** What the review knows about a request beside the request itself. */
export interface RequestContext {
  /** The session directory and the worktree. */
  directories: readonly string[];
  parsed?: ParsedCommand | undefined;
  /** The tool whose call raised the request, when the transcript shows it. */
  tool?: string | undefined;
}

/** A tool that only reads files or the web, and the question whether such a
 *  tool may go outside the project. */
export function isReadingTool(
  { permission, patterns }: PermissionRequest,
  tool: string | undefined,
): boolean {
  if (permission === "external_directory")
    return tool !== undefined && READING_TOOLS.has(tool);
  if (permission === "webfetch")
    return patterns.length > 0 && patterns.every((p) => WEB_ADDRESS.test(p));
  return READING_TOOLS.has(permission) || permission === "websearch";
}

/** The command a request asks to run, or asks to let out of the project. */
function commandOf(
  { permission, metadata }: PermissionRequest,
  tool: string | undefined,
): string | undefined {
  let command: unknown;
  if (permission === "bash") command = metadata.command;
  else if (permission === "external_directory" && SHELL_TOOLS.has(tool ?? ""))
    command = metadata.command ?? asObjectLike(metadata.toolInput)?.command;
  return typeof command === "string" ? command : undefined;
}

/** A git command runs in the session's own repository, not in a stated
 *  directory or in the config directory, where it would write its index. An
 *  `external_directory` request does not say where its command runs. */
function readsOwnRepository(
  { permission, metadata }: PermissionRequest,
  directories: readonly string[],
  places: ProtectedPlaces,
): boolean {
  const workdir =
    metadata.workdir ?? asObjectLike(metadata.toolInput)?.workdir ?? "";
  return (
    permission === "bash" &&
    workdir === "" &&
    directories.length > 0 &&
    directories.every(
      (directory) => !reachesTarget(directory, [], places.targets),
    )
  );
}

/** Whether the text of the request's command shows that it only reads, and
 *  that any file it prints into is outside the protected places. */
export function isReadingCommand(
  request: PermissionRequest,
  { directories, parsed, tool }: RequestContext,
  places: ProtectedPlaces,
): boolean {
  const command = commandOf(request, tool);
  // The proof reads the command as a POSIX shell does.
  if (command === undefined || process.platform === "win32") return false;
  if (command.trim() === "" || command.length > MAX_COMMAND) return false;
  const isParsed = parsed !== undefined && request.permission === "bash";
  const found = readOnlyCommand(isParsed ? parsed : parseCommand(command));
  if (found === undefined) return false;
  if (
    found.readsRepository &&
    !readsOwnRepository(request, directories, places)
  )
    return false;
  const outside = outsideOf(places);
  return found.outputs.every((path) => outside(expandStart(path)));
}
