import type { PolicyRule } from "../../../kernel/reviewer-config.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
import { validateCondition } from "../../policy/config-rule-condition.ts";
import { policyRulesEntry } from "../services/startup-reasons.ts";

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

/** The `Record` annotation makes a `PolicyRule` field missing from this list a
 *  compile error. */
const RULE_KEY_MEMBERS: Record<keyof PolicyRule, true> = {
  id: true,
  source: true,
  when: true,
  effect: true,
  reason: true,
};
const RULE_KEY_LIST = Object.keys(RULE_KEY_MEMBERS);
const RULE_KEYS: ReadonlySet<string> = new Set(RULE_KEY_LIST);

export const HAVE_UNKNOWN_KEY = `have a key other than ${RULE_KEY_LIST.slice(0, -1).join(", ")} and ${RULE_KEY_LIST.at(-1)}`;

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

export function resolvePolicyRules(value: unknown): PolicyRule[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((raw) => checkRule(raw).rule)
    .filter((rule): rule is PolicyRule => rule !== null);
}

/** A rule with both problems counts once, as invalid. */
export interface RuleIssues {
  invalid: number;
  /** Otherwise valid rules with an unrecognised key, dropped or not. */
  unknownKey: number;
}

/** The problems in a policyRules value. Trusted layers use this to refuse
 *  silent degradation: an admin rule that vanishes on a typo must block
 *  auto-approval, not just disappear. */
export function countRuleIssues(value: unknown): RuleIssues {
  if (!Array.isArray(value))
    return { invalid: value === undefined ? 0 : 1, unknownKey: 0 };
  const valid = value
    .map(checkRule)
    .filter(({ rule, unknownKey }) => rule !== null || unknownKey);
  return {
    invalid: value.length - valid.length,
    unknownKey: valid.filter(({ unknownKey }) => unknownKey).length,
  };
}

export function ruleDegradation(
  { invalid, unknownKey }: RuleIssues,
  layer: string,
): string[] {
  const entries: string[] = [];
  if (invalid > 0)
    entries.push(
      policyRulesEntry(invalid, layer, "were dropped by validation"),
    );
  if (unknownKey > 0)
    entries.push(policyRulesEntry(unknownKey, layer, HAVE_UNKNOWN_KEY));
  return entries;
}

function tagProject(rule: unknown): Record<string, unknown> {
  return { ...asObjectLike(rule), source: "project" };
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

/** The unrecognised keys of `allow` rules are not counted: a project `allow`
 *  never applies. */
export function countProjectRuleIssues(value: unknown): RuleIssues {
  if (!Array.isArray(value)) return countRuleIssues(value);
  const rules = value.map(tagProject);
  return {
    invalid: countRuleIssues(rules).invalid,
    unknownKey: countRuleIssues(rules.filter((r) => r.effect !== "allow"))
      .unknownKey,
  };
}
