import { basename, resolve } from "node:path";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import type { StartDirectory } from "../../analysis/walk/command-directories.ts";
import { interpreterFamily } from "../../analysis/walk/executable-family.ts";
import { executedScripts } from "../../analysis/walk/interpreter-script-target.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import { includeEvidenceFile } from "../files/evidence-file-reader.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import { startDirectoryFor } from "../files/shell-workdir.ts";
import { startSegments } from "../files/start-segments.ts";
import { localExecutableCommand } from "../providers/local-command.ts";
import { sourceCommand } from "../providers/source-command.ts";
import { localScriptText, recordFor } from "./local-script-record.ts";

export interface LocalScriptEnrichmentResult {
  text: string;
}

const INTERPRETERS = new Set([
  "python",
  "node",
  "bun",
  "deno",
  "tsx",
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "ash",
  "ruby",
  "perl",
]);

interface InterpreterScript {
  interpreter: string;
  path: string;
}

function interpreterScripts(tokens: string[]): InterpreterScript[] {
  const command = localExecutableCommand(tokens)?.tokens;
  const executable = command?.[0];
  if (command === undefined || executable === undefined) return [];
  const interpreter = interpreterFamily(basename(executable));
  if (!INTERPRETERS.has(interpreter)) return [];
  return executedScripts(command, 0, interpreter).map((path) => ({
    interpreter,
    path,
  }));
}

// A relative script after an unresolved cd has no known location.
function unlocated(
  segment: ShellCommandSegmentWithDirectory,
  path: string,
): boolean {
  return segment.directory === undefined && !path.startsWith("/");
}

function scriptKey(
  script: InterpreterScript,
  segment: ShellCommandSegmentWithDirectory,
  directory: string,
): string {
  return `${script.interpreter}\0${unlocated(segment, script.path) ? `unresolved:${script.path}` : resolve(segment.directory ?? directory, script.path)}`;
}

function unlocatedEvidence(
  path: string,
  segment: ShellCommandSegmentWithDirectory,
): FileEvidence {
  return {
    source: "file",
    path,
    status: "unavailable",
    reason: segment.directoryReason ?? "working directory is unresolved",
  };
}

interface EvidenceScope {
  directory: string;
  rootDirectory: string;
  worktree: string;
  maxChars: number;
}

function scriptEvidence(
  script: InterpreterScript,
  segment: ShellCommandSegmentWithDirectory,
  scope: EvidenceScope,
): Promise<FileEvidence> {
  if (unlocated(segment, script.path))
    return Promise.resolve(unlocatedEvidence(script.path, segment));
  return includeEvidenceFile(
    script.path,
    segment.directory ?? scope.directory,
    scope.rootDirectory,
    scope.worktree,
    scope.maxChars,
  );
}

/** `rootDirectory` is the approved evidence root, which can sit above
 *  `directory` (package-script expansion passes the session directory).
 *  `start` is where the command starts; omitted, it is derived from the request's stated workdir. */
export async function enrichLocalScriptEvidence(
  request: PermissionRequest,
  directory: string,
  worktree: string,
  maxChars: number,
  rootDirectory: string = directory,
  start?: StartDirectory,
): Promise<LocalScriptEnrichmentResult> {
  if (request.permission !== "bash") return { text: "" };
  const segments = startSegments(
    sourceCommand(request),
    start ?? (await startDirectoryFor(request, directory)),
  );
  const records: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();

  for (const segment of segments) {
    for (const script of interpreterScripts(segment.tokens)) {
      const key = scriptKey(script, segment, directory);
      if (seen.has(key)) continue;
      seen.add(key);
      // biome-ignore lint/performance/noAwaitInLoops: kept sequential on the evidence trust path: the script count comes from the reviewed command, so one script evidence file is open at a time (includeEvidenceFile closes its handle and retries a missing file once after 100 ms); records are appended in command order
      const file = await scriptEvidence(script, segment, {
        directory,
        rootDirectory,
        worktree,
        maxChars,
      });
      records.push(recordFor(script.interpreter, file.path, file));
    }
  }

  return { text: localScriptText(records, maxChars) };
}
