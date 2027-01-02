// The audit record schema.

import type {
  AskDecision,
  EvidenceConfidence,
} from "../../../kernel/actor-context-types.ts";
import type {
  ReviewDecision,
  ReviewOutcome,
  RiskLevel,
  ScopeAlignment,
  UserAuthorization,
} from "../../../kernel/review-decision.ts";
import type {
  DecisionSource,
  EscalatedFrom,
  EscalationDisposition,
  ManualResolution,
  ReviewExecutionResult,
  SystemOneScores,
} from "../../../kernel/review-result.ts";
import type { ActorProfile } from "../../../kernel/reviewer-config.ts";
import type { RedirectedFile } from "../../evidence/ssh/ssh-redirected-files.ts";

export interface ReviewAuditRecord {
  /**
   * Audit schema version. Present on every record; readers default a missing
   * field to `1` (additive — old records are still valid).
   * Bump only on a breaking change to the record shape.
   */
  schemaVersion?: number;
  reviewID?: string;
  hostRequestID?: string;
  hostGeneration?: "v1" | "v2";
  hostVersion?: string;
  generation?: string;
  nativeAction?: string;
  directory?: string;
  application?:
    | "evaluation-returned"
    | "reply-accepted"
    | "human-pending"
    | "superseded"
    | "cancelled"
    | "unknown";
  pluginVersion?: string;
  effectiveConfigHash?: string;
  actionFingerprint?: string;
  /** Version of the structured-decision schema the reviewer was asked to emit. */
  decisionSchemaVersion?: number;
  /** Version of the reviewer system prompt used for this decision. */
  promptVersion?: string;
  /** Which layer produced the outcome (brake, policy, reviewer, supersede,
   *  failure-safe). Absent on legacy v1 records. */
  decisionSource?: DecisionSource;
  timestamp: string;
  durationMs: number;
  requestID: string;
  sessionID: string;
  permission: string;
  /** Stable hash of the canonical request (permission, patterns, metadata,
   *  tool) for cross-record correlation. Absent on legacy v1 records. */
  actionHash?: string;
  outcome: ReviewExecutionResult["kind"];
  reason: string;
  riskLevel?: RiskLevel;
  userAuthorization?: UserAuthorization;
  /** How well the action aligned with the recovered intent (from the reviewer
   *  decision). Absent when no reviewer decision was reached. */
  scopeAlignment?: ScopeAlignment;
  confidence?: number;
  /** The reviewer's own rating of its evidence. `evidenceCompleteness` scores what
   *  the plugin found in the session, not what the reviewer saw. */
  reviewerEvidence?: ReviewDecision["evidence_completeness"];
  /** A reasoning or chat reviewer's rationale, only when `reason` does not already start with it. */
  reviewerRationale?: string;
  /**
   * Structured outcome emitted by the reviewer LLM before gates/disposition.
   * Absent when no valid structured decision was produced (brake, policy,
   * failure-safe, supersede).
   */
  reviewerOutcome?: ReviewOutcome;
  /**
   * How an internal escalate was disposed. Present only when the logical result
   * was escalate (or a gate converted allow→escalate) and enforcement chose
   * manual or deny. Absent for explicit deny, allow, and manual-superseded.
   */
  escalationDisposition?: EscalationDisposition;
  /** The model that produced the final reviewer decision. */
  reviewerModel?: string;
  /** Present when a System One result was handed to a reasoning reviewer;
   *  `trigger` says why. */
  reviewerEscalatedFrom?: EscalatedFrom;
  /** How an escalation from the System One backend, a brake rule set to ask, or
   *  a session change question was reached. */
  resolution?: ManualResolution;
  /** Warnings on the resolved config (inert or invalid settings); present
   *  only when there are any. Not the evidence `warnings` below. */
  configWarnings?: string[];
  /** Jev's scores whenever its parsed decision was used, including when a
   *  reasoning reviewer made the final call. Absent for an approval of a
   *  partly read request. */
  systemOne?: SystemOneScores;
  /** Per-phase timings. Absent on legacy v1 records and on deterministic paths
   *  that never reach that phase. */
  timings?: {
    contextMs?: number;
    enrichmentMs?: number;
    reviewerMs?: number;
    replyMs?: number;
  };
  /** Non-fatal warnings accumulated during evidence collection/analysis. */
  warnings?: string[];
  reviewerSessionID?: string;
  /** Content identity and inspection mode only; never script text or local path. */
  verifiedScript?: {
    sha256: string;
    status: "full" | "reused" | "unavailable";
    bytes?: number;
  };
  /** Root session of the request's ancestry (additive; absent when lineage was
   *  unavailable). */
  rootSessionID?: string;
  /** Overall evidence completeness for the request (additive). */
  evidenceCompleteness?: string;
  /** Resolved actor snapshot for audit (additive). Uses identityCompleteness
   *  (not the decision's numeric confidence) to avoid field ambiguity; v2 also
   *  carries identitySource + confidence. */
  actor?: {
    name?: string;
    mode?: string;
    profile: ActorProfile;
    identityCompleteness: "complete" | "partial" | "unknown";
    /** How the agent identity was established (tool-message, session-api,
     *  unavailable, …). Absent on legacy v1 records. */
    identitySource?: string;
    /** Reliability of the identity claim. Absent on legacy v1 records. */
    confidence?: EvidenceConfidence;
    delegationDepth?: number;
  };
  ssh?: Array<{
    destination: string;
    port?: string;
    remoteCommandSha256?: string;
    stdinSource?: string;
    stdinStatus?: string;
    stdinReason?: string;
    /** Set with a redirected file: whether the far side may run it. */
    executesStdin?: boolean;
    redirectedFiles?: RedirectedFile[];
  }>;
  /** Additive capability snapshot for audit (observe-only). */
  capability?: {
    actionClass: string;
    summary: string;
    parserCompleteness: string;
    executesCode?: boolean;
    createsAdHocCode?: boolean;
    invokesPackageLifecycleScripts?: boolean;
    writeEffects?: {
      temporaryWrite?: boolean;
      workspaceWrite?: boolean;
      externalWrite?: boolean;
      deletion?: boolean;
    };
    networkObserved?: boolean;
    credentialRead?: boolean;
    privilegeEscalation?: boolean;
    persistence?: boolean;
    remoteEnabled?: boolean;
    gitMutation?: boolean;
  };
  /** Additive policy trace for audit (observe-only). */
  policyTrace?: {
    effectivePolicyHash: string;
    matchedRules: Array<{
      id: string;
      source: string;
      effect: string;
      reason: string;
    }>;
    finalRoute: string;
    mode: string;
  };
  /** Ask decisions in scope for the review, one entry per question, from the last few dialogs (observe-only).
   *  The prompt section has its own limits, so the two can differ. */
  askDecisions?: Array<
    Pick<AskDecision, "at" | "label" | "question" | "answer">
  >;
}
