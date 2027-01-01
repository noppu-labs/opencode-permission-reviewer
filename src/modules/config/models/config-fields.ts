import type {
  ActorProfile,
  RepositoryTrust,
  ReviewerConfig,
  Strictness,
} from "../../../kernel/reviewer-config.ts";
import { ACTOR_PROFILES } from "../../policy/config-rule-condition.ts";

/** The strictness order, from strictest to loosest. */
// biome-ignore lint/nursery/useExplicitType: `as const satisfies` keeps the literal values the schema enum and panel use
export const STRICTNESS_ORDER = [
  "strict",
  "balanced",
  "permissive",
] as const satisfies readonly Strictness[];

export function isStrictness(value: unknown): value is Strictness {
  return (STRICTNESS_ORDER as readonly unknown[]).includes(value);
}

/** Absent resolves to `defaultValue`; anything else not listed fails closed
 *  to `strict`. */
export function resolveStrictness(
  value: unknown,
  defaultValue: Strictness,
): Strictness {
  if (value === undefined) return defaultValue;
  return isStrictness(value) ? value : "strict";
}

export function atLeastAsStrict(
  value: Strictness,
  baseline: Strictness,
): boolean {
  return STRICTNESS_ORDER.indexOf(value) <= STRICTNESS_ORDER.indexOf(baseline);
}

/** Parse a trusted name→profile mapping. Invalid entries are dropped. */
export function resolveActorProfiles(
  value: unknown,
): Record<string, ActorProfile> {
  if (typeof value !== "object" || value === null) return {};
  const out: Record<string, ActorProfile> = {};
  for (const [name, profile] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (
      typeof profile === "string" &&
      ACTOR_PROFILES.has(profile as ActorProfile)
    ) {
      out[name] = profile as ActorProfile;
    }
  }
  return out;
}

export function userDecisionFields(
  source: Record<string, unknown>,
): Pick<
  ReviewerConfig,
  "escalationMode" | "sessionSteeringStrictness" | "otherPluginAskStrictness"
> {
  return {
    escalationMode: source.escalationMode === "deny" ? "deny" : "manual",
    sessionSteeringStrictness: resolveStrictness(
      source.sessionSteeringStrictness,
      "balanced",
    ),
    otherPluginAskStrictness: resolveStrictness(
      source.otherPluginAskStrictness,
      "balanced",
    ),
  };
}

/** Invalid values fall back to `standard`, `strict` and `false`. None of these
 *  adds a hand-off to the escalation reviewer, so system-one-routing.ts reports
 *  them as a config warning, never degradation. */
export function systemOneRoutingFields(
  source: Record<string, unknown>,
): Pick<
  ReviewerConfig,
  | "systemOneEscalation"
  | "reasoningReviewerAllowStrictness"
  | "systemOneDenialReview"
> {
  return {
    systemOneEscalation:
      source.systemOneEscalation === "reasoning-first"
        ? "reasoning-first"
        : "standard",
    reasoningReviewerAllowStrictness: resolveStrictness(
      source.reasoningReviewerAllowStrictness,
      "balanced",
    ),
    systemOneDenialReview: source.systemOneDenialReview === true,
  };
}

export function resolveRepositoryTrust(value: unknown): RepositoryTrust {
  if (value === "trusted") return "trusted";
  if (value === "untrusted") return "untrusted";
  return "unknown";
}

export function nonEmptyStringOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

/** The trimmed string, or undefined when it is not a string or is blank. */
export function trimmedText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

/** A single-key object for a present value and an empty one for an absent
 *  value, so an optional field keeps its place in the output key order. */
export function optional<K extends string, V>(
  key: K,
  value: V | undefined,
): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}
