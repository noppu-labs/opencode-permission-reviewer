import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { evidenceJson } from "../../../utils/evidence-json.ts";
import { newRemoteReads } from "../../analysis/ssh/ssh-remote-reads.ts";
import type { StartDirectory } from "../../analysis/walk/command-directories.ts";
import { type FileEvidence, sha256 } from "../files/file-evidence.ts";
import { startDirectoryFor } from "../files/shell-workdir.ts";
import { startSegments } from "../files/start-segments.ts";
import type { EvidenceScope } from "../providers/provider.ts";
import { sourceCommand } from "../providers/source-command.ts";
import { sshCalls } from "./ssh-call.ts";
import { type CallStdin, callStdin } from "./ssh-call-stdin.ts";
import {
  findSshIndex,
  parseSsh,
  type SshInvocation,
} from "./ssh-command-segments.ts";
import { sshRecord } from "./ssh-record.ts";
import {
  type RedirectedFile,
  type RedirectedPath,
  redirectedSection,
} from "./ssh-redirected-files.ts";
import {
  deterministicDenial,
  earlierSegments,
  needsStdinFile,
  pipelineProducer,
  stdinEvidence,
} from "./ssh-stdin-source.ts";

export interface SshAuditSummary {
  destination: string;
  port?: string;
  remoteCommandSha256?: string;
  stdinSource?: string;
  stdinStatus?: string;
  stdinReason?: string;
  /** Set with a redirected file: whether the far side may run it. */
  executesStdin?: boolean;
  /** The redirected files that the evidence lists for this ssh. */
  redirectedFiles?: RedirectedFile[];
}

export interface SshEnrichmentResult {
  text: string;
  audit: SshAuditSummary[];
  preflightDenial?: string;
}

export async function enrichSshEvidence(
  request: PermissionRequest,
  directory: string,
  worktree: string,
  maxChars: number,
  start?: StartDirectory,
): Promise<SshEnrichmentResult> {
  if (request.permission !== "bash") return { text: "", audit: [] };
  const command = sourceCommand(request);

  // Track the working directory across `cd` chains, subshell groups, and
  // pipelines (same representation the local-script and git enrichments use)
  // so a stdin source resolves where the producing command runs, not against
  // the ssh segment's directory.
  const segments = startSegments(
    command,
    start ?? (await startDirectoryFor(request, directory)),
  );
  const scope: EvidenceScope = { directory, worktree, maxChars };
  const records: Array<Record<string, unknown>> = [];
  const audit: SshAuditSummary[] = [];
  const preflightDenials: string[] = [];
  const callAt = sshCalls(segments);
  const reads = newRemoteReads();
  const redirected: RedirectedPath[] = [];

  for (const [segmentIndex, segment] of segments.entries()) {
    const parsed = sshInvocation(segment.tokens);
    if (!parsed) continue;

    const found = pipelineProducer(segments, segmentIndex);
    const producer = found?.producer;
    // biome-ignore lint/performance/noAwaitInLoops: kept sequential on the evidence trust path: the segment count comes from the reviewed command, so one stdin evidence file is open at a time; records, audit entries and preflight denials are appended in command order
    const stdin = await stdinEvidence(segment, producer, scope);
    const remoteCommandSha256 = remoteCommandDigest(parsed);
    const denial = deterministicDenial(
      stdin,
      found === undefined ? [] : earlierSegments(segments, found.index),
    );
    if (denial) preflightDenials.push(denial);
    const input = callStdin(
      callAt.get(segmentIndex),
      parsed.remoteCommand,
      segment.preceding,
      reads,
    );
    records.push(
      sshRecord(
        parsed,
        segment.preceding,
        stdin,
        remoteCommandSha256,
        input.executes,
      ),
    );
    audit.push(auditEntry(parsed, stdin, remoteCommandSha256, input));
    const call = records.length;
    redirected.push(...input.files.map((path) => ({ call, path, segment })));
  }

  if (records.length === 0) return { text: "", audit: [] };
  const section = await redirectedSection(redirected, command, scope);
  return {
    text: `SSH_ANALYSIS\n${boundedRecords(records, maxChars)}${section.text}`,
    audit: audit.map((entry, index) => ({
      ...entry,
      ...section.audit.get(index + 1),
    })),
    ...(preflightDenials.length === 0
      ? {}
      : { preflightDenial: preflightDenials.join(" ") }),
  };
}

/** Whether the ssh evidence of `request` could hold a preflight denial. Reads
 *  no file. A command that cannot be read counts as one that could. */
export function mayGivePreflightDenial(request: PermissionRequest): boolean {
  if (request.permission !== "bash") return false;
  try {
    const segments = startSegments(sourceCommand(request), {
      directory: undefined,
    });
    return segments.some(
      ({ tokens }, index) =>
        sshInvocation(tokens) !== undefined && needsStdinFile(segments, index),
    );
  } catch {
    return true;
  }
}

function sshInvocation(tokens: string[]): SshInvocation | undefined {
  const sshIndex = findSshIndex(tokens);
  if (sshIndex < 0) return;
  return parseSsh(tokens, sshIndex);
}

function remoteCommandDigest(parsed: SshInvocation): string | undefined {
  return parsed.remoteCommand ? sha256(parsed.remoteCommand) : undefined;
}

function auditEntry(
  parsed: SshInvocation,
  stdin: FileEvidence | undefined,
  remoteCommandSha256: string | undefined,
  { executes, files }: CallStdin,
): SshAuditSummary {
  return {
    destination: parsed.destination,
    ...(parsed.port === undefined ? {} : { port: parsed.port }),
    ...(remoteCommandSha256 === undefined ? {} : { remoteCommandSha256 }),
    ...(stdin === undefined
      ? {}
      : { stdinSource: stdin.path, stdinStatus: stdin.status }),
    ...(stdin?.reason === undefined ? {} : { stdinReason: stdin.reason }),
    ...(files.length === 0 ? {} : { executesStdin: executes }),
  };
}

function boundedRecords(
  records: Array<Record<string, unknown>>,
  maxChars: number,
): string {
  const serialized = evidenceJson(records);
  return serialized.length <= maxChars
    ? serialized
    : `${serialized.slice(0, maxChars)}\n<ssh_enrichment_truncated characters="${serialized.length - maxChars}" />`;
}
