import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { evidenceJson } from "../../../utils/evidence-json.ts";
import type { StartDirectory } from "../../analysis/walk/command-directories.ts";
import { startDirectoryFor } from "../files/shell-workdir.ts";
import { sourceCommand } from "../providers/source-command.ts";
import { plannedActions } from "./git-command-plan.ts";
import { verifiedInspection } from "./git-inspection-gate.ts";
import { sanitizeRemoteUrl } from "./git-remote-identity.ts";
import { stateRecord } from "./git-state-record.ts";

export interface GitEnrichmentResult {
  text: string;
}

function unavailable(
  reason: string,
  planned: unknown,
  maxChars: number,
): GitEnrichmentResult {
  return {
    text: `GIT_STATE_ANALYSIS\n${evidenceJson({
      status: "unavailable",
      reason,
      planned,
    }).slice(0, maxChars)}`,
  };
}

export async function enrichGitEvidence(
  request: PermissionRequest,
  directory: string,
  maxChars: number,
  worktree?: string,
  start?: StartDirectory,
): Promise<GitEnrichmentResult> {
  if (request.permission !== "bash") return { text: "" };
  const command = sourceCommand(request);
  const planned = plannedActions(
    command,
    directory,
    start ?? (await startDirectoryFor(request, directory)),
  );
  if (!planned.relevant) return { text: "" };
  const publicPlanned = {
    ...planned,
    remoteCandidates: planned.remoteCandidates.map(sanitizeRemoteUrl),
  };
  const inspection = await verifiedInspection(planned, directory, worktree);
  if (!inspection.ok)
    return unavailable(inspection.reason, publicPlanned, maxChars);
  const serialized = evidenceJson(await stateRecord(planned, inspection));
  const bounded =
    serialized.length <= maxChars
      ? serialized
      : `${serialized.slice(0, maxChars)}\n<git_enrichment_truncated characters="${serialized.length - maxChars}" />`;
  return { text: `GIT_STATE_ANALYSIS\n${bounded}` };
}
