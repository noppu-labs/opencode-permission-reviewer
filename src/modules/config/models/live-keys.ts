import type {
  ReviewerConfig,
  Strictness,
} from "../../../kernel/reviewer-config.ts";
import { isStrictness } from "./config-fields.ts";
import { CONFIDENCE_FLOORS } from "./config-knobs.ts";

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
  "reasoningReviewerAllowStrictness",
  "systemOneDenialReview",
  "timeoutMs",
  "escalationMode",
  "sessionSteeringStrictness",
  "otherPluginAskStrictness",
] as const satisfies readonly (keyof ReviewerConfig)[];

export type LiveKey = (typeof LIVE_KEYS)[number];

const LIVE_KEY_NAMES: readonly string[] = LIVE_KEYS;

export function isLiveKey(name: string): name is LiveKey {
  return LIVE_KEY_NAMES.includes(name);
}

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
  "reasoningReviewerAllowStrictness",
  "systemOneDenialReview",
  "timeoutMs",
  "escalationMode",
] as const satisfies readonly LiveKey[];

export function liveSettingsOf(config: ReviewerConfig): LiveSettings {
  const settings: Record<string, unknown> = {};
  for (const key of LIVE_KEYS) settings[key] = config[key];
  return settings as LiveSettings;
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isInteger = (value: unknown): value is number => Number.isInteger(value);

/** What the loader honors for each file key, typed by the key's value; it
 *  replaces any other value with a default. */
const VALID_LIVE_VALUE: {
  readonly [K in FileLiveKey]: (value: unknown) => value is ReviewerConfig[K];
} = {
  enforcementMode: (v: unknown): v is "enforce" | "observe" =>
    v === "enforce" || v === "observe",
  debug: (v: unknown): v is boolean => typeof v === "boolean",
  reviewBudgetMs: isInteger,
  timeoutMs: isInteger,
  confidenceThreshold: isNumber,
  systemOneConfidenceThreshold: isNumber,
  systemOneReasoningThreshold: isNumber,
  systemOneSupportingConfidenceThreshold: isNumber,
  systemOneScopeAlignmentThreshold: isNumber,
  systemOneIncompleteEvidenceConfidenceThreshold: isNumber,
  escalationMode: (v: unknown): v is "manual" | "deny" =>
    v === "manual" || v === "deny",
  systemOneEscalation: (v: unknown): v is "standard" | "reasoning-first" =>
    v === "standard" || v === "reasoning-first",
  reasoningReviewerAllowStrictness: (v: unknown): v is Strictness =>
    isStrictness(v),
  sessionSteeringStrictness: (v: unknown): v is Strictness => isStrictness(v),
  otherPluginAskStrictness: (v: unknown): v is Strictness => isStrictness(v),
  systemOneDenialReview: (v: unknown): v is boolean => typeof v === "boolean",
};

/** Whether a value a file sets for `key` is one the loader honors. */
export function isValidLiveValue(key: LiveKey, value: unknown): boolean {
  return key === "configDegraded" || VALID_LIVE_VALUE[key](value);
}

/** The keys where a higher number is the stricter setting. */
function isFloor(key: LiveKey): key is keyof typeof CONFIDENCE_FLOORS {
  return key in CONFIDENCE_FLOORS;
}

/** The value a key takes when the global file's value is not one the loader
 *  honors: the last good one, or the project file's value when that is the
 *  stricter of the two. `reasoningReviewerAllowStrictness`,
 *  `sessionSteeringStrictness` and `otherPluginAskStrictness` are not here: an
 *  invalid one takes the loader's result. `project` is the raw value the project
 *  file sets; a number is clamped to the key's bounds as the loader clamps it. */
export function keptLiveValue(
  key: FileLiveKey,
  last: unknown,
  project: unknown,
): unknown {
  if (isFloor(key) && isNumber(last) && isNumber(project)) {
    const [, max] = CONFIDENCE_FLOORS[key];
    return Math.min(max, Math.max(last, project));
  }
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
  const merged: Partial<ReviewerConfig> = { ...base };
  const target: Record<string, unknown> = merged;
  for (const key of keys) {
    if (source[key] === undefined) delete target[key];
    else target[key] = source[key];
  }
  return merged as ReviewerConfig;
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
