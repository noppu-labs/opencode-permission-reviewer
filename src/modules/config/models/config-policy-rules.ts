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

/** An unrecognised key may be a misspelled `when`, without which the rule
 *  would match every request. */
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

/** Tag a project layer's entries as project rules, whatever `source` they
 *  declare. */
export function asProjectRules(rules: readonly unknown[]): object[] {
  return rules.map((rule) => ({ ...(rule as object), source: "project" }));
}

/** Parse declarative policy rules. Malformed entries are dropped, and so is a
 *  rule with an unrecognised key, unless it is a project rule: those can only
 *  tighten, so dropping one would lose a restriction. */
export function resolvePolicyRules(value: unknown): PolicyRule[] {
  if (!Array.isArray(value)) return [];
  const out: PolicyRule[] = [];
  for (const raw of value) {
    const rule = parsePolicyRule(raw);
    if (rule === null) continue;
    if (rule.source === "project" || !hasUnknownKey(raw as object))
      out.push(rule);
  }
  return out;
}

/** How many entries of a trusted layer's policyRules are invalid. Trusted
 *  layers use this to refuse silent degradation: an admin rule that vanishes on
 *  a typo must block auto-approval, not just disappear. An unrecognised key
 *  counts even in a rule that calls itself a project rule. */
export function countInvalidPolicyRules(value: unknown): number {
  if (value === undefined) return 0;
  if (!Array.isArray(value)) return 1;
  return value.filter(
    (raw) => parsePolicyRule(raw) === null || hasUnknownKey(raw),
  ).length;
}

/** How many project entries are dropped, and how many apply despite an
 *  unrecognised key. */
export function countProjectRuleIssues(value: unknown): {
  dropped: number;
  unknownKey: number;
} {
  if (!Array.isArray(value))
    return { dropped: value === undefined ? 0 : 1, unknownKey: 0 };
  const rules = asProjectRules(value);
  const applied = rules.filter((rule) => parsePolicyRule(rule) !== null);
  return {
    dropped: rules.length - applied.length,
    unknownKey: applied.filter(hasUnknownKey).length,
  };
}
