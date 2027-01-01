// No file in the TUI ship list may import this one: it imports zod.
// The resolver does not read it, so change both; see docs/DEVELOPMENT.md.
import { z } from "zod";
import {
  BRAKE_RULES,
  type EmergencyBrakeSettings,
} from "../../../kernel/emergency-brake-settings.ts";
import type {
  EscalationReviewerConfig,
  PolicyCondition,
  PolicyRule,
  ReviewerConfig,
  RiskPolicy,
  SystemOneProviderConfig,
} from "../../../kernel/reviewer-config.ts";
import {
  ACTION_CLASSES,
  ACTOR_PROFILES,
  CONDITION_FLAG_KEYS,
} from "../../policy/config-rule-condition.ts";
import { STRICTNESS_ORDER } from "./config-fields.ts";
import {
  CONFIDENCE_FLOORS,
  CONTEXT_BUDGETS,
  LINEAGE_LIMITS,
  MAX_COMMAND_CHARS_BOUNDS,
  REVIEW_BUDGET_BOUNDS,
  REVIEW_TIMEOUT,
} from "./config-knobs.ts";
import {
  bounded,
  flag,
  flags,
  knobs,
  oneOf,
  type ShapeOf,
  text,
} from "./config-schema-fields.ts";

const outputFormat = oneOf(["json_schema", "text"]);
const repositoryTrust = z.enum(["trusted", "untrusted", "unknown"]);
const actorProfile = z.enum([...ACTOR_PROFILES]);
const authorizations = z
  .array(z.enum(["high", "medium", "low", "unknown"]))
  .optional();
const failureMode = oneOf(["manual", "deny"]);

const ESCALATION_REVIEWER: ShapeOf<EscalationReviewerConfig> = {
  model: z.string().describe("provider/model"),
  variant: text().optional(),
  outputFormat,
  timeoutMs: bounded(z.int(), REVIEW_TIMEOUT.timeoutMs).optional(),
};

const SYSTEM_ONE_PROVIDER: ShapeOf<SystemOneProviderConfig> = {
  providerID: z.string().describe("Letters, digits, '.', '_' and '-' only"),
  modelIDs: z
    .array(text())
    .min(1)
    .optional()
    .describe("The System One models; every model on the provider when unset"),
  baseURL: z.string().optional(),
  apiKeyEnv: z
    .string()
    .optional()
    .describe("Name of the environment variable that holds the key"),
  allowInsecureHTTP: flag("Allow plain http to a host other than localhost"),
};

const RISK_CELLS: ShapeOf<RiskPolicy["allow"]> = {
  low: authorizations,
  medium: authorizations,
  high: authorizations,
  critical: authorizations,
};

const RISK_POLICY: ShapeOf<RiskPolicy> = {
  allow: z
    .strictObject(RISK_CELLS)
    .optional()
    .describe("User authorization levels that allow each risk level"),
  minimumConfidence: bounded(z.number(), [0.5, 1]).optional(),
  onInvalidDecision: failureMode,
  onReviewerFailure: failureMode,
};

const CONDITION: ShapeOf<PolicyCondition> = {
  always: z.literal(true).optional().describe("Match everything; use it alone"),
  actionClass: z.array(z.enum(ACTION_CLASSES)).min(1).optional(),
  actorProfile: z.array(actorProfile).min(1).optional(),
  repositoryTrust: z.array(repositoryTrust).min(1).optional(),
  ...flags(CONDITION_FLAG_KEYS, () => z.literal(true)),
};

const POLICY_RULE: ShapeOf<PolicyRule> = {
  id: text(),
  source: z
    .enum(["builtin", "global", "project", "inline"])
    .describe(
      'Where the rule is written: "global" in the global file, "project" in a project file, "inline" in plugin options',
    ),
  effect: z.enum(["review", "manual", "deny", "allow"]),
  reason: text(),
  when: z
    .strictObject(CONDITION)
    .optional()
    .describe(
      "Conditions that must all match; without it the rule always does",
    ),
};

const BRAKE_SWITCHES: ShapeOf<EmergencyBrakeSettings["rules"]> = flags(
  BRAKE_RULES,
  () => z.union([z.boolean(), z.literal("ask")]),
);

const EMERGENCY_BRAKE: ShapeOf<EmergencyBrakeSettings> = {
  enabled: flag("Master switch for the three rule groups"),
  rules: z.strictObject(BRAKE_SWITCHES).optional(),
  trustedHosts: z
    .array(z.string())
    .optional()
    .describe("Hosts such as api.example.com or *.example.com"),
};

/** In the resolver's order. Warnings about wrong types follow it. */
const SETTINGS: ShapeOf<
  Omit<ReviewerConfig, "configDegraded" | "configWarnings">
> = {
  model: z
    .string()
    .optional()
    .describe(
      'Reviewer model, as provider/model, or "session" for the model of the main session',
    ),
  variant: text()
    .optional()
    .describe(
      'Reasoning variant passed to OpenCode. Without one, a fixed model gets "medium" and the session\'s model gets none',
    ),
  outputFormat: outputFormat.describe("How the reviewer returns its decision"),
  escalationReviewer: z
    .strictObject(ESCALATION_REVIEWER)
    .optional()
    .describe(
      "Reasoning reviewer for difficult System One decisions and failures",
    ),
  ...knobs(z.int, REVIEW_TIMEOUT, { timeoutMs: "Review timeout in ms" }),
  reviewBudgetMs: bounded(z.int(), REVIEW_BUDGET_BOUNDS)
    .optional()
    .describe("Total budget in ms for one review, retries included"),
  maxCommandChars: bounded(z.int(), MAX_COMMAND_CHARS_BOUNDS)
    .optional()
    .describe(
      "Longest pending command shown in full, never below maxPartChars; default twice maxPartChars, at most 50000",
    ),
  ...knobs(z.int, CONTEXT_BUDGETS, {
    maxContextChars: "Total transcript evidence budget",
    maxPartChars: "Budget per message part",
    maxEnrichmentChars: "SSH, script and Git evidence budget",
    maxIntentChars: "User-intent history budget",
    transcriptMessages: "Recent messages shown to the reviewer",
    intentMessages: "User intents kept",
    historyMessages: "Operational messages fetched",
  }),
  ...knobs(z.number, CONFIDENCE_FLOORS, {
    confidenceThreshold: "Minimum confidence to act without asking",
    systemOneConfidenceThreshold: "System One outcome-confidence floor",
    systemOneReasoningThreshold:
      "Combined allow and deny probability that sends a System One escalation to reasoning; up to the default, one that leans towards allow can go there too",
    systemOneSupportingConfidenceThreshold:
      "Weakest supporting confidence with which System One can allow",
    systemOneScopeAlignmentThreshold:
      "Intent-scope signal with which System One can allow",
    systemOneIncompleteEvidenceConfidenceThreshold:
      "Confidence System One needs to allow on incomplete evidence",
  }),
  systemOneEscalation: oneOf(["standard", "reasoning-first"]).describe(
    "Where an escalation that starts at System One goes first",
  ),
  reasoningReviewerAllowStrictness: oneOf(STRICTNESS_ORDER).describe(
    "When the reasoning reviewer's allow counts although it rated its evidence partial",
  ),
  systemOneDenialReview: flag(
    "Send uncertain System One denials to escalationReviewer",
  ),
  systemOneProvider: z
    .strictObject(SYSTEM_ONE_PROVIDER)
    .optional()
    .describe("A System One provider you run yourself"),
  retainReviewSessions: flag("Keep reviewer sessions, for debugging"),
  audit: flag("Append one audit record per review"),
  auditPath: z
    .string()
    .optional()
    .describe("Audit file, as an absolute path or one under ~/"),
  policy: z.string().optional().describe("Replaces the built-in policy text"),
  debug: flag("Verbose logs on stderr"),
  enforcementMode: oneOf(["observe", "enforce"]).describe(
    "Whether policyRules apply or are only audited",
  ),
  escalationMode: oneOf(["manual", "deny"]).describe(
    "Whether a final escalation goes to you or is denied",
  ),
  sessionSteeringStrictness: oneOf(STRICTNESS_ORDER).describe(
    "Who decides when an agent changes or writes to a session, or sets up or starts an automation, through OpenCode's API",
  ),
  otherPluginAskStrictness: oneOf(STRICTNESS_ORDER).describe(
    "Who decides on a question on which another plugin left a message (OpenCode 2)",
  ),
  protectedConfigEscalation: flag(
    "Send requests that could change the global config to you without a review",
  ),
  ...knobs(z.int, LINEAGE_LIMITS, {
    maxSessionDepth: "How far parent sessions are followed",
    maxParentSessions: "Parent sessions read for actor context",
  }),
  actorProfiles: z
    .record(z.string(), actorProfile)
    .optional()
    .describe("Agent name to profile"),
  riskPolicy: z
    .strictObject(RISK_POLICY)
    .optional()
    .describe("What may be allowed at each risk level, and the failure modes"),
  repositoryTrust: repositoryTrust
    .optional()
    .describe("Repository trust level the policy rules see"),
  policyRules: z
    .array(z.strictObject(POLICY_RULE))
    .optional()
    .describe("Declarative rules; the most restrictive match wins"),
  askDecisions: flag("Show the reviewer your answers in agent ask dialogs"),
  emergencyBrake: z
    .strictObject(EMERGENCY_BRAKE)
    .optional()
    .describe("Emergency brake switches and trusted hosts"),
};

export const CONFIG_SCHEMA: z.ZodObject = z.strictObject({
  $schema: z.string().optional().describe("JSON Schema for editors; no effect"),
  ...SETTINGS,
});

/** The settings each object may hold, by its path without list indexes. */
export const SETTING_NAMES: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries({
    "": SETTINGS,
    escalationReviewer: ESCALATION_REVIEWER,
    riskPolicy: RISK_POLICY,
    "riskPolicy.allow": RISK_CELLS,
    policyRules: POLICY_RULE,
    emergencyBrake: EMERGENCY_BRAKE,
    "emergencyBrake.rules": BRAKE_SWITCHES,
  }).map(([path, shape]) => [path, Object.keys(shape)]),
);
