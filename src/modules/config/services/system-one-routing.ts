import {
  type ReviewerConfig,
  SESSION_MODEL,
  type SystemOneProviderConfig,
} from "../../../kernel/reviewer-config.ts";
import { trimmedText } from "../models/config-fields.ts";
import { systemOneProviderWarnings } from "../models/system-one-provider-config.ts";
import {
  isSystemOneReviewerModel,
  systemOneProviderFor,
} from "./reviewer-model.ts";
import { isInvalidModel } from "./trusted-degradation.ts";

/** The least review time a hand-off needs; with less the request escalates. */
export const HANDOFF_BUDGET_FLOOR_MS = 15_000;

export interface SystemOneRouting {
  /** reasoning-first is configured AND active (Jev model + valid escalationReviewer). */
  reasoningFirst: boolean;
  /** denial review is configured AND active (same conditions). */
  denialReview: boolean;
}

/** A non-Jev model is reported first: no escalationReviewer fixes that. */
function inertCause(
  config: ReviewerConfig,
): "not-jev" | "no-reviewer" | undefined {
  if (!isSystemOneReviewerModel(config.model, config.systemOneProvider))
    return "not-jev";
  if (config.escalationReviewer === undefined) return "no-reviewer";
  return undefined;
}

export function resolveSystemOneRouting(
  config: ReviewerConfig,
): SystemOneRouting {
  const active = inertCause(config) === undefined;
  return {
    reasoningFirst: active && config.systemOneEscalation === "reasoning-first",
    denialReview: active && config.systemOneDenialReview,
  };
}

/** Warnings for settings that are on but inert. */
export function systemOneRoutingWarnings(config: ReviewerConfig): string[] {
  const cause = inertCause(config);
  if (cause === undefined) return [];
  const warnings: string[] = [];
  if (config.systemOneEscalation === "reasoning-first") {
    warnings.push(
      cause === "not-jev"
        ? 'systemOneEscalation "reasoning-first" is inactive: the reviewer model is not a System One model'
        : 'systemOneEscalation "reasoning-first" is inactive: no escalationReviewer is configured; System One escalations still go to you',
    );
  }
  if (config.systemOneDenialReview) {
    warnings.push(
      cause === "not-jev"
        ? "systemOneDenialReview is inactive: the reviewer model is not a System One model"
        : "systemOneDenialReview is inactive: no escalationReviewer is configured; System One denials stay final",
    );
  }
  return warnings;
}

/** Standard routing hands off too, so neither routing key gates this. The
 *  default budget always leaves the floor, so only an explicit one can warn. */
function budgetFloorWarnings(config: ReviewerConfig): string[] {
  const budget = config.reviewBudgetMs;
  if (budget === undefined || inertCause(config) !== undefined) return [];
  if (budget - config.timeoutMs >= HANDOFF_BUDGET_FLOOR_MS) return [];
  return [
    `reviewBudgetMs ${budget} leaves less than ${HANDOFF_BUDGET_FLOOR_MS} ms after timeoutMs; hand-offs to the reasoning reviewer will escalate to you instead`,
  ];
}

/** System One is never the escalation reviewer, so only `model` is checked. */
export function systemOneModelWarnings(config: ReviewerConfig): string[] {
  const target = systemOneProviderFor(config.model, config.systemOneProvider);
  const warning = target?.provider.configWarning?.(target.modelID);
  return warning === undefined ? [] : [warning];
}

function followsSessionWarning(provider: SystemOneProviderConfig): string {
  const session =
    provider.modelIDs === undefined
      ? `a session on provider "${provider.providerID}"`
      : "a session on one of its modelIDs";
  // OpenCode 1 cuts a warning at 200 characters.
  return `systemOneProvider does not review: model is "${SESSION_MODEL}"; ${session} cannot be reviewed. Remove systemOneProvider or set model to one of its models`;
}

function inactiveProviderWarning(
  model: string,
  provider: SystemOneProviderConfig,
): string | undefined {
  if (model === SESSION_MODEL) return followsSessionWarning(provider);
  if (systemOneProviderFor(model, provider)?.provider.generic === true) return;
  const cause =
    systemOneProviderFor(model)?.providerID === provider.providerID
      ? "is served by a built-in System One provider, which takes priority; its baseURL and apiKeyEnv are not used"
      : `is not a System One model on provider "${provider.providerID}"`;
  return `systemOneProvider is inactive: config.model "${model}" ${cause}`;
}

/** The provider's own warnings, then whether it is inert. */
function systemOneProviderConfigWarnings(
  config: ReviewerConfig,
  modelIgnored: boolean,
): string[] {
  const provider = config.systemOneProvider;
  if (provider === undefined) return [];
  const inactive = modelIgnored
    ? undefined
    : inactiveProviderWarning(config.model, provider);
  return [
    ...systemOneProviderWarnings(provider),
    ...(inactive === undefined ? [] : [inactive]),
  ];
}

/** A present source value the resolver did not keep was invalid. A blank or
 *  non-text `auditPath` counts as absent. The warning names the setting and
 *  leaves its value out, because warnings are copied into audit records. */
function invalidValueWarnings(
  config: ReviewerConfig,
  source: Record<string, unknown>,
): string[] {
  const warnings: string[] = [];
  const {
    systemOneEscalation: escalation,
    reasoningReviewerAllowStrictness: strictness,
    systemOneDenialReview: denial,
    sessionSteeringStrictness: steering,
  } = source;
  if (escalation !== undefined && escalation !== config.systemOneEscalation) {
    warnings.push(
      'systemOneEscalation is not "standard" or "reasoning-first"; using "standard"',
    );
  }
  if (
    strictness !== undefined &&
    strictness !== config.reasoningReviewerAllowStrictness
  ) {
    warnings.push(
      'reasoningReviewerAllowStrictness is not "strict", "balanced" or "permissive"; using "strict"',
    );
  }
  if (denial !== undefined && denial !== config.systemOneDenialReview) {
    warnings.push("systemOneDenialReview is not a boolean; using false");
  }
  if (steering !== undefined && steering !== config.sessionSteeringStrictness) {
    warnings.push(
      'sessionSteeringStrictness is not "strict", "balanced" or "permissive"; using "strict"',
    );
  }
  if (
    trimmedText(source.auditPath) !== undefined &&
    config.auditPath === undefined
  ) {
    warnings.push(
      "auditPath does not name a file by an absolute path or one under ~/; using the default path",
    );
  }
  return warnings;
}

/** configWarnings goes last, after configDegraded: resolveConfig's key order is part of its output.
 *  `extraWarnings` come after the routing ones. An invalid `model` leaves out the
 *  warnings about `config.model`, which is then a default the user never wrote. */
export function withSystemOneRoutingWarnings(
  config: ReviewerConfig,
  source: Record<string, unknown>,
  extraWarnings: readonly string[] = [],
): ReviewerConfig {
  const modelIgnored = isInvalidModel(source.model);
  const warnings = [
    ...invalidValueWarnings(config, source),
    ...(modelIgnored
      ? []
      : [
          ...systemOneRoutingWarnings(config),
          ...systemOneModelWarnings(config),
        ]),
    ...systemOneProviderConfigWarnings(config, modelIgnored),
    ...(modelIgnored ? [] : budgetFloorWarnings(config)),
    ...extraWarnings,
  ];
  return warnings.length === 0
    ? config
    : { ...config, configWarnings: warnings };
}
