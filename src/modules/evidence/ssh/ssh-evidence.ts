import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { evidenceJson } from "../../../utils/evidence-json.ts";
import type { StartDirectory } from "../../analysis/walk/command-directories.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import { startDirectoryFor } from "../files/shell-workdir.ts";
import { startSegments } from "../files/start-segments.ts";
import type { EvidenceScope } from "../providers/provider.ts";
import { sourceCommand } from "../providers/source-command.ts";
import { sshCalls } from "./ssh-call.ts";
import {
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
import { addRedirected } from "./ssh-redirected-stdin.ts";
import { type StdinFileReader, stdinFileReader } from "./ssh-stdin-files.ts";
import {
  deterministicDenial,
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
  const readFile = stdinFileReader(scope);
  const callAt = sshCalls(segments);
  const calls: SshCallEvidence[] = [];
  const preflightDenials: string[] = [];

  for (const [segmentIndex, segment] of segments.entries()) {
    const parsed = sshInvocation(segment.tokens);
    if (!parsed) continue;

    const found = pipelineProducer(segments, segmentIndex);
    const producer = found?.producer;
    // biome-ignore lint/performance/noAwaitInLoops: kept sequential on the evidence trust path: the segment count comes from the reviewed command, so one stdin evidence file is open at a time; records, audit entries and preflight denials are appended in command order
    const piped = await stdinEvidence(segment, producer, readFile);
    const denial = deterministicDenial(piped, segments, found?.index ?? 0);
    if (denial) preflightDenials.push(denial);
    calls.push(callEvidence(segment, parsed, piped, callAt.get(segmentIndex)));
  }

  if (calls.length === 0) return { text: "", audit: [] };
  const text = await evidenceText(calls, command, readFile, maxChars);
  return {
    text: `SSH_ANALYSIS\n${text}`,
    audit: calls.map(auditEntry),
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

function auditEntry({
  parsed,
  stdin,
  notShown,
}: SshCallEvidence): SshAuditSummary {
  const remoteCommandSha256 = remoteCommandDigest(parsed);
  const files = stdinFiles(stdin.sources).map(stdinAudit);
  if (notShown !== undefined)
    files.push({
      stdinStatus: "truncated",
      stdinReason: `redirections into ssh that the evidence does not show: ${notShown}`,
    });
  const [first, ...others] = files;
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

/** The records, and after them the number of redirections left out. The
 *  redirected files get only the room that the records leave without them. */
async function evidenceText(
  calls: SshCallEvidence[],
  command: string,
  readFile: StdinFileReader,
  maxChars: number,
): Promise<string> {
  const base = evidenceJson(calls.map(recordOf));
  const { shown, notShown } = await addRedirected(
    calls,
    command,
    readFile,
    maxChars - base.length,
  );
  const text = bounded(
    shown === 0 ? base : evidenceJson(calls.map(recordOf)),
    maxChars,
  );
  return notShown === 0
    ? text
    : `${text}\n<ssh_redirections_not_shown count="${notShown}" />`;
}

function bounded(serialized: string, maxChars: number): string {
  return serialized.length <= maxChars
    ? serialized
    : `${serialized.slice(0, maxChars)}\n<ssh_enrichment_truncated characters="${serialized.length - maxChars}" />`;
}
