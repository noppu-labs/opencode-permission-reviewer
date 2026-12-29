import { basename } from "node:path";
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
import type { EvidenceScope } from "../providers/provider.ts";
import { sourceCommand } from "../providers/source-command.ts";
import { localScriptText, recordFor } from "./local-script-record.ts";
import {
  type InterpreterScript,
  type ScriptSource,
  scriptSource,
} from "./local-script-source.ts";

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

const AMBIGUOUS_PATH_REASON =
  "the path has .. after a symbolic link or a missing folder, so the file the interpreter runs is not known";

function interpreterScripts(tokens: string[]): InterpreterScript[] {
  const command = localExecutableCommand(tokens)?.tokens;
  const executable = command?.[0];
  if (command === undefined || executable === undefined) return [];
  const interpreter = interpreterFamily(basename(executable));
  if (!INTERPRETERS.has(interpreter)) return [];
  return executedScripts(command, 0, interpreter).map((script) => ({
    interpreter,
    ...script,
  }));
}

// A relative script after an unresolved cd has no known location, and neither
// has one in a folder whose name the shell changes.
function unlocated(
  segment: ShellCommandSegmentWithDirectory,
  { path, unresolved }: InterpreterScript,
): boolean {
  return (
    unresolved || (segment.directory === undefined && !path.startsWith("/"))
  );
}

async function locatedSource(
  script: InterpreterScript,
  segment: ShellCommandSegmentWithDirectory,
  directory: string,
): Promise<ScriptSource | undefined> {
  return unlocated(segment, script)
    ? undefined
    : scriptSource(script, directory);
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

type ReadScope = Pick<EvidenceScope, "worktree" | "maxChars"> & {
  rootDirectory: string;
};

async function scriptEvidence(
  source: ScriptSource,
  directory: string,
  scope: ReadScope,
): Promise<FileEvidence> {
  if (source.ambiguous)
    return {
      source: "file",
      path: source.name,
      status: "unavailable",
      reason: AMBIGUOUS_PATH_REASON,
    };
  return includeEvidenceFile(
    source.path,
    directory,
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

  const scripts = segments.flatMap((segment) =>
    interpreterScripts(segment.tokens).map((script) => ({ script, segment })),
  );
  for (const { script, segment } of scripts) {
    const base = segment.directory ?? directory;
    // biome-ignore lint/performance/noAwaitInLoops: kept sequential on the evidence trust path: the script count comes from the reviewed command, so one script evidence file is open at a time (includeEvidenceFile closes its handle and retries a missing file once after 100 ms); records are appended in command order
    const source = await locatedSource(script, segment, base);
    const key = `${script.interpreter}\0${source?.key ?? `unresolved:${script.path}`}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const file =
      source === undefined
        ? unlocatedEvidence(script.path, segment)
        : await scriptEvidence(source, base, {
            rootDirectory,
            worktree,
            maxChars,
          });
    records.push(recordFor(script.interpreter, file.path, file));
  }

  return { text: localScriptText(records, maxChars) };
}
