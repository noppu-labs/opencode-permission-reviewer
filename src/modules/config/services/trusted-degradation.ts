import type { SystemOneProviderConfig } from "../../../kernel/reviewer-config.ts";
import {
  countRuleIssues,
  HAVE_UNKNOWN_KEY,
  ruleDegradation,
} from "../models/config-policy-rules.ts";
import { systemOneProviderIssue } from "../models/system-one-provider-config.ts";
import type { ConfigLayer } from "./layer-read.ts";
import {
  isProviderModelId,
  isValidEscalationReviewer,
} from "./reviewer-model.ts";
import type { InlineOptionsTrust } from "./sources.ts";
import {
  INVALID_MODEL,
  ignoredSettingEntry,
  invalidModelEntry,
  isInvalidModelEntry,
  UNUSABLE_GLOBAL_FILE,
} from "./startup-reasons.ts";

/** Trusted mode fields and the values resolveConfig honors. A mistyped mode
 *  silently falls back to the less restrictive default in resolveConfig, so it
 *  gets the same fail-closed treatment as a dropped rule: visible degradation
 *  instead of a quiet downgrade. */
const MODE_FIELDS = [
  ["enforcementMode", ["enforce", "observe"]],
  ["escalationMode", ["manual", "deny"]],
] as const;

export function isInvalidModel(model: unknown): boolean {
  return model !== undefined && !isProviderModelId(model);
}

/** `entries`, with one for an invalid `model` when they have none. */
export function withInvalidModel(
  entries: readonly string[],
  model: unknown,
): string[] {
  return isInvalidModel(model) && !entries.some(isInvalidModelEntry)
    ? [...entries, INVALID_MODEL]
    : [...entries];
}

function invalidModel(
  raw: Record<string, unknown>,
  layer: "global" | "inline",
): string[] {
  return isInvalidModel(raw.model) ? [invalidModelEntry(layer)] : [];
}

/** `systemOneProvider` is the one the merged trusted layers resolve to, so a
 *  reviewer is judged against the provider the final config will have. */
function invalidEscalationReviewer(
  raw: Record<string, unknown>,
  layer: "global" | "inline",
  systemOneProvider: SystemOneProviderConfig | undefined,
): string[] {
  const reviewer = raw.escalationReviewer;
  if (
    reviewer === undefined ||
    isValidEscalationReviewer(reviewer, systemOneProvider)
  )
    return [];
  return systemOneProvider !== undefined && isValidEscalationReviewer(reviewer)
    ? [
        ignoredSettingEntry(
          layer,
          "escalationReviewer",
          `is a System One model on systemOneProvider "${systemOneProvider.providerID}" and was ignored`,
        ),
      ]
    : [
        ignoredSettingEntry(
          layer,
          "escalationReviewer",
          "is invalid and was ignored",
        ),
      ];
}

function invalidSystemOneProvider(
  raw: Record<string, unknown>,
  layer: "global" | "inline",
): string[] {
  if (raw.systemOneProvider === undefined) return [];
  const issue = systemOneProviderIssue(raw.systemOneProvider);
  return issue === undefined
    ? []
    : [
        ignoredSettingEntry(
          layer,
          "systemOneProvider",
          `is invalid and was ignored: ${issue}`,
        ),
      ];
}

function invalidModes(
  raw: Record<string, unknown>,
  layer: "global" | "inline",
): string[] {
  const invalid: string[] = [];
  for (const [key, valid] of MODE_FIELDS) {
    const value = raw[key];
    if (value !== undefined && !(valid as readonly unknown[]).includes(value)) {
      invalid.push(`${layer} config ${key} is invalid and was ignored`);
    }
  }
  return invalid;
}

const UNTIL_RELOADED =
  "automatic approval stays disabled until it is fixed and, if OpenCode started with it, OpenCode is restarted";
const NOT_REVIEWED = `requests are not reviewed and ${UNTIL_RELOADED}`;

const RULES_UNTIL_RELOADED =
  "automatic approval stays disabled until they are fixed and, if OpenCode started with them, OpenCode is restarted";

function warnUntilFixed(
  entries: string[],
  effect = "automatic approval stays disabled until it is fixed",
): string[] {
  for (const entry of entries) {
    console.warn(`permission-reviewer: ${entry}; ${effect}`);
  }
  return entries;
}

/** A TRUSTED layer that exists but cannot be honored may have lost the very
 *  restrictions it was supposed to carry (deny rules, enforce mode, stricter
 *  thresholds). That must degrade the config — automatic approval stays off
 *  until the file is fixed — instead of quietly reactivating defaults. Each
 *  reason is also warned about. */
export function globalLayerDegradation(
  layer: ConfigLayer,
  systemOneProvider?: SystemOneProviderConfig,
): string[] {
  if (layer.status === "malformed" || layer.status === "read-error")
    return warnUntilFixed([UNUSABLE_GLOBAL_FILE[layer.status]], NOT_REVIEWED);
  if (layer.status !== "ok") return [];
  const degraded = [
    ...warnUntilFixed(invalidModel(layer.raw, "global"), NOT_REVIEWED),
    ...warnUntilFixed(
      invalidEscalationReviewer(layer.raw, "global", systemOneProvider),
      UNTIL_RELOADED,
    ),
  ];
  const rules = countRuleIssues(layer.raw.policyRules);
  if (rules.invalid > 0) {
    console.warn(
      `permission-reviewer: ${rules.invalid} policy rule(s) in the global config are invalid and were dropped; ${RULES_UNTIL_RELOADED}`,
    );
  }
  if (rules.unknownKey > 0) {
    console.warn(
      `permission-reviewer: ${rules.unknownKey} policy rule(s) in the global config ${HAVE_UNKNOWN_KEY}; ${RULES_UNTIL_RELOADED}`,
    );
  }
  return [
    ...degraded,
    ...ruleDegradation(rules, "the global config"),
    ...warnUntilFixed(
      invalidSystemOneProvider(layer.raw, "global"),
      UNTIL_RELOADED,
    ),
    ...warnUntilFixed(invalidModes(layer.raw, "global")),
  ];
}

/** Same visibility for trusted inline options, without console.warn.
 *  resolveConfig still clamps each value to the safe default; this only
 *  records that the trusted input was lost. */
export function inlineDegradation(
  inlineOptions: Record<string, unknown> | undefined,
  inlineTrust: InlineOptionsTrust,
  systemOneProvider?: SystemOneProviderConfig,
): string[] {
  if (inlineTrust !== "trusted") return [];
  if (inlineOptions === undefined) return [];
  return [
    ...ruleDegradation(
      countRuleIssues(inlineOptions.policyRules),
      "inline config",
    ),
    ...invalidModel(inlineOptions, "inline"),
    ...invalidEscalationReviewer(inlineOptions, "inline", systemOneProvider),
    ...invalidSystemOneProvider(inlineOptions, "inline"),
    ...invalidModes(inlineOptions, "inline"),
  ];
}
