import type {
  ReviewerConfig,
  SystemOneProviderConfig,
} from "../../../kernel/reviewer-config.ts";
import {
  countRuleIssues,
  ruleDegradation,
  UNKNOWN_KEY_IGNORED,
} from "../models/config-policy-rules.ts";
import { systemOneProviderIssue } from "../models/system-one-provider-config.ts";
import type { ConfigLayer } from "./layer-read.ts";
import {
  isProviderModelId,
  isValidEscalationReviewer,
} from "./reviewer-model.ts";
import type { InlineOptionsTrust } from "./sources.ts";

/** Trusted mode fields and the values resolveConfig honors. A mistyped mode
 *  silently falls back to the less restrictive default in resolveConfig, so it
 *  gets the same fail-closed treatment as a dropped rule: visible degradation
 *  instead of a quiet downgrade. */
const MODE_FIELDS = [
  ["enforcementMode", ["enforce", "observe"]],
  ["escalationMode", ["manual", "deny"]],
] as const;

function invalidModelEntry(layer: "global" | "inline"): string {
  return `${layer} ${INVALID_MODEL}`;
}

/** The entry of a config resolved without the loader, which names the layer. */
const INVALID_MODEL = "config model is invalid and was ignored";

export function isInvalidModelEntry(entry: string): boolean {
  return (
    entry === INVALID_MODEL ||
    entry === invalidModelEntry("global") ||
    entry === invalidModelEntry("inline")
  );
}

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

/** Stands in for the entry above once the file is fixed: `model` is read at
 *  startup only. */
export const MODEL_NEEDS_RESTART =
  "the model was invalid when OpenCode started; restart OpenCode to use the corrected one";

/** Why no model may review under `config`, or undefined when one may.
 *  `config.model` then holds a model the user's file does not ask for: the
 *  default, or the one a running session started with. */
export function noModelReason(
  config: Pick<ReviewerConfig, "configDegraded">,
): string | undefined {
  const entries = config.configDegraded ?? [];
  const invalid = entries.find(isInvalidModelEntry);
  if (invalid !== undefined)
    return `${invalid}. Set model to a provider/model ID in the trusted config, and restart OpenCode if it started with the invalid one.`;
  return entries.includes(MODEL_NEEDS_RESTART)
    ? `${MODEL_NEEDS_RESTART}.`
    : undefined;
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
        `${layer} config escalationReviewer is a System One model on systemOneProvider "${systemOneProvider.providerID}" and was ignored`,
      ]
    : [`${layer} config escalationReviewer is invalid and was ignored`];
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
        `${layer} config systemOneProvider is invalid and was ignored: ${issue}`,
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
      invalid.push(
        `${layer} config ${key} ${JSON.stringify(value)} is invalid and was ignored`,
      );
    }
  }
  return invalid;
}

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
 *  reason found in a readable global file is also warned about. */
export function globalLayerDegradation(
  layer: ConfigLayer,
  systemOneProvider?: SystemOneProviderConfig,
): string[] {
  if (layer.status === "malformed")
    return ["global config file is malformed and was ignored"];
  if (layer.status === "read-error")
    return ["global config file exists but could not be read"];
  if (layer.status !== "ok") return [];
  const degraded = [
    ...warnUntilFixed(
      invalidModel(layer.raw, "global"),
      "requests are not reviewed and automatic approval stays disabled until it is fixed and, if OpenCode started with it, OpenCode is restarted",
    ),
    ...warnUntilFixed(
      invalidEscalationReviewer(layer.raw, "global", systemOneProvider),
    ),
  ];
  const rules = countRuleIssues(layer.raw.policyRules);
  if (rules.dropped > 0) {
    console.warn(
      `permission-reviewer: ${rules.dropped} policy rule(s) in the global config are invalid and were dropped; automatic approval stays disabled until they are fixed`,
    );
  }
  if (rules.unknownKey > 0) {
    console.warn(
      `permission-reviewer: ${rules.unknownKey} policy rule(s) in the global config ${UNKNOWN_KEY_IGNORED}; automatic approval stays disabled until they are fixed`,
    );
  }
  return [
    ...degraded,
    ...ruleDegradation(rules, "the global config"),
    ...warnUntilFixed(invalidSystemOneProvider(layer.raw, "global")),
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
