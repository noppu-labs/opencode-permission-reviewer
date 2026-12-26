import type { PermissionRequest } from "../../../src/kernel/permission-request.ts";
import type { ReviewEnvelope } from "../../../src/modules/context/models/review-envelope.ts";
import type { Outcome } from "./core.ts";
import { BenchmarkError } from "./errors.ts";
import { type PluginVersion, PRETEND_PROJECT } from "./open-version.ts";

export type RawConfig = Parameters<PluginVersion["config"]["resolveConfig"]>[0];

export interface Answer {
  outcome: Outcome;
  id: string;
  incomplete: boolean;
  truncated: boolean;
}

export async function answer(
  version: PluginVersion,
  command: string,
  raw: RawConfig,
  workdir?: string,
): Promise<Answer> {
  const request: PermissionRequest = {
    id: "p",
    sessionID: "s",
    permission: "bash",
    patterns: [command],
    always: [],
    metadata: {
      command,
      toolInput: workdir === undefined ? { command } : { command, workdir },
    },
  };
  const config = version.config.resolveConfig(raw);
  const { parsed, capability } = version.commandEvidence.analyzeBashCommand(
    request,
    { directory: PRETEND_PROJECT, worktree: PRETEND_PROJECT },
    { directory: version.workdir.statedShellWorkdir(request, PRETEND_PROJECT) },
  );
  if (
    command.trim() !== "" &&
    (parsed === undefined || capability === undefined)
  ) {
    throw new BenchmarkError("command analysis failed");
  }
  const envelope: ReviewEnvelope = {
    request,
    directory: PRETEND_PROJECT,
    worktree: PRETEND_PROJECT,
    transcript: "",
    intentHistory: "",
    enrichment: "",
    sshAudit: [],
    requestingTool: "shell",
    ...(parsed === undefined ? {} : { parsedCommand: parsed }),
    ...(capability === undefined ? {} : { capability }),
  };
  let called = false;
  const result = await version.engine.evaluateReview(request, config, {
    collect: async (): Promise<ReviewEnvelope> => envelope,
    review: async (pending: ReviewEnvelope) => {
      called = true;
      pending.actionEvidenceComplete =
        pending.actionEvidenceComplete !== false &&
        version.promptContext.buildEvidenceResult(pending, config)
          .actionEvidenceComplete;
      return {
        kind: "allow",
        reason: "yes",
        decisionSource: "llm-reviewer",
        decision: {
          version: 2,
          outcome: "allow",
          risk_level: "low",
          user_authorization: "high",
          scope_alignment: "aligned",
          evidence_completeness: "sufficient",
          rationale: "yes",
          confidence: 1,
        },
      };
    },
    active: (): boolean => true,
    auxiliarySession: (): boolean => false,
    observe: (): void => {},
  });
  let outcome: Outcome;
  if (!called) {
    outcome = result.kind === "deny" ? "refused" : "asked";
  } else if (result.kind === "allow") {
    outcome = "left-to-reviewer";
  } else {
    outcome = "asked-after-yes";
  }
  return {
    outcome,
    id: `${result.kind}|${result.decisionSource}|${result.reason}`,
    incomplete: envelope.actionEvidenceComplete === false,
    truncated: envelope.parsedCommand?.analysisTruncated === true,
  };
}
