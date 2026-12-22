import type { PolicyRule } from "../../../kernel/reviewer-config.ts";
import { validateCondition } from "../../policy/config-rule-condition.ts";

const VALID_EFFECTS: ReadonlySet<string> = new Set([
  "review",
  "manual",
  "deny",
  "allow",
]);
const VALID_SOURCES: ReadonlySet<string> = new Set([
  "builtin",
  "global",
  "project",
  "inline",
]);

const RULE_KEYS: ReadonlySet<string> = new Set([
  "id",
  "source",
  "when",
  "effect",
  "reason",
]);

/** The fields every rule needs, already checked against their closed sets. */
interface RuleFields {
  id: string;
  source: PolicyRule["source"];
  effect: PolicyRule["effect"];
  reason: string;
  when?: unknown;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function hasRuleFields(r: Record<string, unknown>): r is RuleFields & {
  [key: string]: unknown;
} {
  return (
    isNonEmptyString(r.id) &&
    typeof r.source === "string" &&
    VALID_SOURCES.has(r.source) &&
    typeof r.effect === "string" &&
    VALID_EFFECTS.has(r.effect) &&
    isNonEmptyString(r.reason)
  );
}

function hasUnknownKey(rule: object): boolean {
  return Object.entries(rule).some(
    ([key, value]) => value !== undefined && !RULE_KEYS.has(key),
  );
}

/** Parse one declarative policy rule. Malformed entries return null so the
 *  caller decides whether dropping them is safe (untrusted layer) or must
 *  degrade the config (trusted layer — a dropped restriction may be the whole
 *  point of the rule). A missing `when` is a valid universal rule. */
function parsePolicyRule(raw: unknown): PolicyRule | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!hasRuleFields(r)) return null;
  // No `when` at all: a universal rule. `{ always: true }` is the explicit
  // spelling of the same thing for admins who prefer it.
  if (r.when === undefined)
    return { id: r.id, source: r.source, effect: r.effect, reason: r.reason };
  if (typeof r.when !== "object" || r.when === null) return null;
  const when = validateCondition(r.when as Record<string, unknown>);
  if (when === null) return null;
  return {
    id: r.id,
    source: r.source,
    when,
    effect: r.effect,
    reason: r.reason,
  };
}

/** The rule an entry gives, or null when it is dropped. An unrecognised key may
 *  be a misspelled `when`, so the rule may match more than its author meant: an
 *  `allow` is dropped, and a rule that restricts applies without the key. */
function checkRule(raw: unknown): {
  rule: PolicyRule | null;
  unknownKey: boolean;
} {
  const rule = parsePolicyRule(raw);
  const unknownKey = rule !== null && hasUnknownKey(raw as object);
  return {
    rule: unknownKey && rule?.effect === "allow" ? null : rule,
    unknownKey,
  };
}

/** Parse declarative policy rules, leaving out the dropped ones. */
export function resolvePolicyRules(value: unknown): PolicyRule[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((raw) => checkRule(raw).rule)
    .filter((rule): rule is PolicyRule => rule !== null);
}

/** Ends each message about the `unknownKey` count. It does not say that the
 *  rules apply: a live reload reports them, but rules load at startup. */
export const UNKNOWN_KEY_IGNORED =
  "have a key that is not recognised and was ignored";

export interface RuleIssues {
  dropped: number;
  /** Rules kept despite an unrecognised key. */
  unknownKey: number;
}

/** What `resolvePolicyRules` does with a policyRules value. Trusted layers use
 *  this to refuse silent degradation: an admin rule that vanishes on a typo
 *  must block auto-approval, not just disappear. */
export function countRuleIssues(value: unknown): RuleIssues {
  if (!Array.isArray(value))
    return { dropped: value === undefined ? 0 : 1, unknownKey: 0 };
  const kept = value.map(checkRule).filter(({ rule }) => rule !== null);
  return {
    dropped: value.length - kept.length,
    unknownKey: kept.filter(({ unknownKey }) => unknownKey).length,
  };
}

/** The degradation entries for a trusted layer's policyRules. */
export function ruleDegradation(
  { dropped, unknownKey }: RuleIssues,
  layer: string,
): string[] {
  const entries: string[] = [];
  if (dropped > 0)
    entries.push(
      `${dropped} policy rule(s) from ${layer} were dropped by validation`,
    );
  if (unknownKey > 0)
    entries.push(
      `${unknownKey} policy rule(s) from ${layer} ${UNKNOWN_KEY_IGNORED}`,
    );
  return entries;
}

function tagProject(rule: unknown): object {
  return { ...(rule as object), source: "project" };
}

/** A project layer's entries as the merge adds them: tagged as project rules,
 *  whatever `source` they declare, and without unrecognised keys, which cost a
 *  project rule nothing. */
export function asProjectRules(rules: readonly unknown[]): object[] {
  return rules.map((rule) =>
    Object.fromEntries(
      Object.entries(tagProject(rule)).filter(([key]) => RULE_KEYS.has(key)),
    ),
  );
}

export function countProjectRuleIssues(value: unknown): RuleIssues {
  if (!Array.isArray(value)) return countRuleIssues(value);
  return {
    dropped: countRuleIssues(asProjectRules(value)).dropped,
    unknownKey: countRuleIssues(value.map(tagProject)).unknownKey,
  };
}
