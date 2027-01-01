import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { resolveEmergencyBrake } from "../models/config-emergency-brake.ts";
import {
  isStringArray,
  optional,
  resolveActorProfiles,
  resolveRepositoryTrust,
  systemOneRoutingFields,
  trimmedText,
  userDecisionFields,
} from "../models/config-fields.ts";
import {
  CONFIDENCE_FLOORS,
  CONTEXT_BUDGETS,
  integerKnobs,
  LINEAGE_LIMITS,
  numberKnobs,
  optionalKnobs,
  REVIEW_TIMEOUT,
} from "../models/config-knobs.ts";
import { resolvePolicyRules } from "../models/config-policy-rules.ts";
import { resolveRiskPolicy } from "../models/config-risk-policy.ts";
import { resolveSystemOneProvider } from "../models/system-one-provider-config.ts";
import { DEFAULT_CONFIG } from "./default-config.ts";
import { namesFixedFile } from "./panel-values.ts";
import {
  isReviewerModel,
  resolveEscalationReviewer,
  resolveVariant,
} from "./reviewer-model.ts";
import { withSystemOneRoutingWarnings } from "./system-one-routing.ts";
import { withInvalidModel } from "./trusted-degradation.ts";

// biome-ignore lint/performance/noBarrelFile: the built-in defaults are part of this module's surface, and sit in default-config.ts to keep each file small
export { DEFAULT_CONFIG } from "./default-config.ts";

/** Total deadline for a review, shared by the server and TUI watchdog. */
export function reviewBudgetMs(config: ReviewerConfig): number {
  const escalationMs = config.escalationReviewer?.timeoutMs ?? config.timeoutMs;
  return (
    config.reviewBudgetMs ??
    config.timeoutMs + Math.max(config.timeoutMs, escalationMs) + 60_000
  );
}

type FlagKey =
  | "retainReviewSessions"
  | "audit"
  | "debug"
  | "askDecisions"
  | "protectedConfigEscalation";

function flag(source: Record<string, unknown>, key: FlagKey): boolean {
  const value = source[key];
  return typeof value === "boolean" ? value : DEFAULT_CONFIG[key];
}

/** A relative path would depend on the directory the host runs in, and `~`, `~/` and `/`
 *  name no file, so they are dropped here and reported by system-one-routing.ts
 *  as a config warning. */
function resolveAuditPathOption(value: unknown): string | undefined {
  const path = trimmedText(value);
  return path !== undefined && namesFixedFile(path) ? path : undefined;
}

export function resolveConfig(
  options: Record<string, unknown> | undefined,
): ReviewerConfig {
  const source = options ?? {};
  const brake = resolveEmergencyBrake(source.emergencyBrake);
  const systemOneProvider = resolveSystemOneProvider(source.systemOneProvider);
  const configDegraded = withInvalidModel(
    isStringArray(source.configDegraded) ? source.configDegraded : [],
    source.model,
  );
  const model = isReviewerModel(source.model)
    ? source.model
    : DEFAULT_CONFIG.model;
  // Key order is part of the output: the server hashes the serialized config.
  const resolved: ReviewerConfig = {
    model,
    variant: resolveVariant(model, source.variant),
    outputFormat: source.outputFormat === "text" ? "text" : "json_schema",
    ...optional(
      "escalationReviewer",
      resolveEscalationReviewer(
        source.escalationReviewer,
        DEFAULT_CONFIG.timeoutMs,
        systemOneProvider,
      ),
    ),
    ...integerKnobs(source, REVIEW_TIMEOUT, DEFAULT_CONFIG),
    ...optionalKnobs(source),
    ...integerKnobs(source, CONTEXT_BUDGETS, DEFAULT_CONFIG),
    ...numberKnobs(source, CONFIDENCE_FLOORS, DEFAULT_CONFIG),
    ...systemOneRoutingFields(source),
    ...optional("systemOneProvider", systemOneProvider),
    retainReviewSessions: flag(source, "retainReviewSessions"),
    audit: flag(source, "audit"),
    ...optional("auditPath", resolveAuditPathOption(source.auditPath)),
    ...optional("policy", trimmedText(source.policy)),
    debug: flag(source, "debug"),
    enforcementMode:
      source.enforcementMode === "enforce"
        ? "enforce"
        : DEFAULT_CONFIG.enforcementMode,
    ...userDecisionFields(source),
    protectedConfigEscalation: flag(source, "protectedConfigEscalation"),
    ...integerKnobs(source, LINEAGE_LIMITS, DEFAULT_CONFIG),
    actorProfiles: resolveActorProfiles(source.actorProfiles),
    riskPolicy: resolveRiskPolicy(source.riskPolicy),
    repositoryTrust: resolveRepositoryTrust(source.repositoryTrust),
    policyRules: resolvePolicyRules(source.policyRules),
    askDecisions: flag(source, "askDecisions"),
    emergencyBrake: brake.settings,
    ...(configDegraded.length > 0 ? { configDegraded } : {}),
  };
  return withSystemOneRoutingWarnings(resolved, source, brake.warnings);
}
