import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import { newRemoteReads } from "../../analysis/ssh/ssh-remote-reads.ts";
import type { StartDirectory } from "../../analysis/walk/command-directories.ts";
import type { FileEvidence } from "../files/file-evidence.ts";
import { startDirectoryFor } from "../files/shell-workdir.ts";
import { startSegments } from "../files/start-segments.ts";
import type { EvidenceScope } from "../providers/provider.ts";
import { sourceCommand } from "../providers/source-command.ts";
import { sshCalls } from "./ssh-call.ts";
import {
  callEvidence,
  remoteCommandDigest,
  type SshCallEvidence,
} from "./ssh-call-evidence.ts";
import {
  findSshIndex,
  parseSsh,
  type SshInvocation,
} from "./ssh-command-segments.ts";
import { readRedirectedAndRender } from "./ssh-evidence-text.ts";
import { stdinFileReader } from "./ssh-stdin-files.ts";
import {
  deterministicDenial,
  pipelineProducer,
  stdinEvidence,
} from "./ssh-stdin-source.ts";
import type { VerifiedScriptEvidence } from "./verified-ssh-script.ts";

/** One file that may reach ssh's stdin or, without a source, the number of
 *  redirections that the evidence does not show. */
type SshStdinAudit =
  | {
      stdinSource: string;
      stdinStatus: FileEvidence["status"];
      stdinReason?: string;
    }
  | { stdinSource?: never; stdinStatus: "truncated"; stdinReason: string };

export interface SshAuditSummary {
  destination: string;
  port?: string;
  remoteCommandSha256?: string;
  stdinSource?: string;
  stdinStatus?: FileEvidence["status"] | VerifiedScriptEvidence["status"];
  stdinReason?: string;
  /** The files after the first, then the number of those not shown, if any. */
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
  const reads = newRemoteReads();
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
    calls.push(
      callEvidence(
        calls.length + 1,
        segment,
        parsed,
        piped,
        callAt.get(segmentIndex),
        reads,
      ),
    );
  }

  if (calls.length === 0) return { text: "", audit: [] };
  const text = await readRedirectedAndRender(
    calls,
    command,
    readFile,
    maxChars,
  );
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
  redirected,
  notShown,
}: SshCallEvidence): SshAuditSummary {
  const remoteCommandSha256 = remoteCommandDigest(parsed);
  const files: SshStdinAudit[] = [stdin.piped, ...redirected].flatMap(
    (source) => (source?.path === undefined ? [] : [stdinAudit(source)]),
  );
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

/** The path comes from the command, so it may hold a credential, and a system
 *  error repeats it. */
function stdinAudit({ path, status, reason }: FileEvidence): SshStdinAudit {
  return {
    stdinSource: redactSecrets(path),
    stdinStatus: status,
    ...(reason === undefined ? {} : { stdinReason: redactSecrets(reason) }),
  };
}
