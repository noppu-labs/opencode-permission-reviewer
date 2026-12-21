import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";

/** The config keys that take effect at the next review when the config file
 *  changes. Every other key is built into long-lived objects at startup and
 *  applies when OpenCode restarts. */
// biome-ignore lint/nursery/useExplicitType: `as const satisfies` keeps the literal keys LiveKey derives from
export const LIVE_KEYS = [
  "enforcementMode",
  "reviewBudgetMs",
  "debug",
  "configDegraded",
  "confidenceThreshold",
  "systemOneConfidenceThreshold",
  "systemOneReasoningThreshold",
  "systemOneSupportingConfidenceThreshold",
  "systemOneScopeAlignmentThreshold",
  "systemOneIncompleteEvidenceConfidenceThreshold",
  "systemOneEscalation",
  "systemOneDenialReview",
  "timeoutMs",
  "escalationMode",
] as const satisfies readonly (keyof ReviewerConfig)[];

export type LiveKey = (typeof LIVE_KEYS)[number];

/** The live keys a config file sets; `configDegraded` is derived. */
export type FileLiveKey = Exclude<LiveKey, "configDegraded">;

/** Every live key is present; an absent value is `undefined`, so a merge
 *  overrides the startup value instead of keeping it. */
export type LiveSettings = {
  [K in LiveKey]: ReviewerConfig[K];
};

/** The keys a primary reviewer model backend reads per review. */
// biome-ignore lint/nursery/useExplicitType: `as const satisfies` keeps the literal keys
export const MODEL_BACKEND_KEYS = [
  "timeoutMs",
  "confidenceThreshold",
  "escalationMode",
] as const satisfies readonly LiveKey[];

/** The escalation reviewer keeps its own timeout, so `timeoutMs` is not here. */
// biome-ignore lint/nursery/useExplicitType: `as const satisfies` keeps the literal keys
export const ESCALATION_BACKEND_KEYS = [
  "confidenceThreshold",
  "escalationMode",
] as const satisfies readonly LiveKey[];

/** `confidenceThreshold` is not read on this path: its decision gate uses the
 *  System One floors. */
// biome-ignore lint/nursery/useExplicitType: `as const satisfies` keeps the literal keys
export const SYSTEM_ONE_BACKEND_KEYS = [
  "systemOneConfidenceThreshold",
  "systemOneReasoningThreshold",
  "systemOneSupportingConfidenceThreshold",
  "systemOneScopeAlignmentThreshold",
  "systemOneIncompleteEvidenceConfidenceThreshold",
  "systemOneEscalation",
  "systemOneDenialReview",
  "timeoutMs",
  "escalationMode",
] as const satisfies readonly LiveKey[];

export function liveSettingsOf(config: ReviewerConfig): LiveSettings {
  const settings: Record<string, unknown> = {};
  for (const key of LIVE_KEYS) settings[key] = config[key];
  return settings as LiveSettings;
}

const isNumber = (value: unknown): boolean =>
  typeof value === "number" && Number.isFinite(value);

/** What the loader honors for each file key; it replaces any other value with
 *  a default. */
const VALID_LIVE_VALUE: Readonly<
  Record<FileLiveKey, (value: unknown) => boolean>
> = {
  enforcementMode: (v: unknown): boolean => v === "enforce" || v === "observe",
  debug: (v: unknown): boolean => typeof v === "boolean",
  reviewBudgetMs: Number.isInteger,
  timeoutMs: Number.isInteger,
  confidenceThreshold: isNumber,
  systemOneConfidenceThreshold: isNumber,
  systemOneReasoningThreshold: isNumber,
  systemOneSupportingConfidenceThreshold: isNumber,
  systemOneScopeAlignmentThreshold: isNumber,
  systemOneIncompleteEvidenceConfidenceThreshold: isNumber,
  escalationMode: (v: unknown): boolean => v === "manual" || v === "deny",
  systemOneEscalation: (v: unknown): boolean =>
    v === "standard" || v === "reasoning-first",
  systemOneDenialReview: (v: unknown): boolean => typeof v === "boolean",
};

/** Whether a value a file sets for `key` is one the loader honors. */
export function isValidLiveValue(key: LiveKey, value: unknown): boolean {
  return key === "configDegraded" || VALID_LIVE_VALUE[key](value);
}

/** The keys where a higher number is the stricter setting. */
const FLOORS: ReadonlySet<LiveKey> = new Set<LiveKey>([
  "confidenceThreshold",
  "systemOneConfidenceThreshold",
  "systemOneReasoningThreshold",
  "systemOneSupportingConfidenceThreshold",
  "systemOneScopeAlignmentThreshold",
  "systemOneIncompleteEvidenceConfidenceThreshold",
]);

/** The value a key takes when the global file's value is not one the loader
 *  honors: the last good one, or the project file's value when that is the
 *  stricter of the two. `project` is the raw value the project file sets. */
export function keptLiveValue(
  key: FileLiveKey,
  last: unknown,
  project: unknown,
): unknown {
  if (FLOORS.has(key) && isNumber(last) && isNumber(project))
    return Math.max(last as number, project as number);
  if (key === "escalationMode" && project === "deny") return "deny";
  if (key === "systemOneEscalation" && project === "standard")
    return "standard";
  if (key === "systemOneDenialReview" && project === false) return false;
  return last;
}

function assignKeys(
  base: ReviewerConfig,
  source: LiveSettings | ReviewerConfig,
  keys: readonly LiveKey[],
): ReviewerConfig {
  const merged: ReviewerConfig = { ...base };
  const target = merged as unknown as Record<string, unknown>;
  for (const key of keys) {
    if (source[key] === undefined) delete target[key];
    else target[key] = source[key];
  }
  return merged;
}

/** The one merge of live values into a config: a value is assigned and an
 *  absent one deletes the key, so no `undefined` is left for the serialized
 *  config to carry. Returns a copy. */
export function applyLive(
  base: ReviewerConfig,
  live: LiveSettings,
): ReviewerConfig {
  return assignKeys(base, live, LIVE_KEYS);
}

/** `startup` with only `keys` taken from the review's config, so a backend
 *  never reads a restart key from a per-review config. Returns a copy. */
export function overlayLive(
  startup: ReviewerConfig,
  review: ReviewerConfig,
  keys: readonly LiveKey[],
): ReviewerConfig {
  return assignKeys(startup, review, keys);
}
