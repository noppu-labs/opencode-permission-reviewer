import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { evidenceJson } from "../../../utils/evidence-json.ts";
import type { StartDirectory } from "../../analysis/walk/command-directories.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import { startDirectoryFor } from "../files/shell-workdir.ts";
import { startSegments } from "../files/start-segments.ts";
import type { EvidenceScope } from "../providers/provider.ts";
import { sourceCommand } from "../providers/source-command.ts";
import {
  addRedirected,
  callEvidence,
  recordOf,
  remoteCommandDigest,
  type SshCallEvidence,
} from "./ssh-call-evidence.ts";
import {
  findSshIndex,
  parseSsh,
  type SshInvocation,
} from "./ssh-command-segments.ts";
import { stdinFiles } from "./ssh-record.ts";
import {
  deterministicDenial,
  earlierSegments,
  pipelineProducer,
  stdinEvidence,
} from "./ssh-stdin-source.ts";

/** One file that may reach ssh's stdin. */
interface SshStdinAudit {
  stdinSource?: string;
  stdinStatus?: string;
  stdinReason?: string;
}

export interface SshAuditSummary extends SshStdinAudit {
  destination: string;
  port?: string;
  remoteCommandSha256?: string;
  /** The files after the first. */
  otherStdin?: SshStdinAudit[];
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
  const calls: SshCallEvidence[] = [];
  const preflightDenials: string[] = [];

  for (const [segmentIndex, segment] of segments.entries()) {
    const parsed = sshInvocation(segment.tokens);
    if (!parsed) continue;

    const found = pipelineProducer(segments, segmentIndex);
    const producer = found?.producer;
    // biome-ignore lint/performance/noAwaitInLoops: kept sequential on the evidence trust path: the segment count comes from the reviewed command, so one stdin evidence file is open at a time; records, audit entries and preflight denials are appended in command order
    const piped = await stdinEvidence(segment, producer, scope);
    const denial = deterministicDenial(
      piped,
      found === undefined ? [] : earlierSegments(segments, found.index),
    );
    if (denial) preflightDenials.push(denial);
    calls.push(callEvidence(segments, segmentIndex, parsed, piped));
  }

  await addRedirected(calls, command, scope);
  const records = calls.map(recordOf);
  const audit = calls.map(auditEntry);

  if (records.length === 0) return { text: "", audit: [] };
  return {
    text: `SSH_ANALYSIS\n${boundedRecords(records, maxChars)}`,
    audit,
    ...(preflightDenials.length === 0
      ? {}
      : { preflightDenial: preflightDenials.join(" ") }),
  };
}

function sshInvocation(tokens: string[]): SshInvocation | undefined {
  const sshIndex = findSshIndex(tokens);
  if (sshIndex < 0) return;
  return parseSsh(tokens, sshIndex);
}

function auditEntry({ parsed, stdin }: SshCallEvidence): SshAuditSummary {
  const remoteCommandSha256 = remoteCommandDigest(parsed);
  const [first, ...others] = stdinFiles(stdin.sources).map(stdinAudit);
  return {
    destination: parsed.destination,
    ...(parsed.port === undefined ? {} : { port: parsed.port }),
    ...(remoteCommandSha256 === undefined ? {} : { remoteCommandSha256 }),
    ...first,
    ...(others.length === 0 ? {} : { otherStdin: others }),
  };
}

function stdinAudit({ path, status, reason }: FileEvidence): SshStdinAudit {
  return {
    stdinSource: path,
    stdinStatus: status,
    ...(reason === undefined ? {} : { stdinReason: reason }),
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
