import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { asObjectLike } from "../../../utils/is-record.ts";

export const PROTECTED_CONFIG_REASON =
  "This request touches the permission reviewer's global config, which controls the emergency brake. Only you can approve it.";

const READ_ONLY_PERMISSIONS = new Set(["read", "glob", "grep", "list"]);
const CONFIG_FILE_NAME = "permission-reviewer.json";

/** Whether a non-read request names the reviewer's global config, directly or
 *  through a command or argument that merely mentions the file. A `bash`
 *  command that only reads it is routed to the user as well; that cost is
 *  accepted because the command text cannot be trusted to tell the two apart. */
export function touchesProtectedConfig(
  request: PermissionRequest,
  protectedPath: string,
): boolean {
  if (READ_ONLY_PERMISSIONS.has(request.permission)) return false;
  const protectedPaths = protectedPathForms(protectedPath);
  return candidateStrings(request).some(
    (text) =>
      text.toLowerCase().includes(CONFIG_FILE_NAME) ||
      protectedPaths.has(expandHome(text)),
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

function expandHome(text: string): string {
  if (text === "~") return homedir();
  if (text.startsWith("~/")) return resolve(homedir(), text.slice(2));
  return resolve(text);
}

function candidateStrings(request: PermissionRequest): string[] {
  const found = [...request.patterns, ...request.always];
  for (const value of Object.values(request.metadata)) {
    if (typeof value === "string") found.push(value);
    for (const inner of Object.values(asObjectLike(value) ?? {})) {
      if (typeof inner === "string") found.push(inner);
    }
  }
  return found;
}
