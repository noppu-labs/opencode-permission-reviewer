import type { z } from "zod";
import { asObjectLike } from "../../../utils/is-record.ts";
import { countProjectRuleIssues } from "../models/config-policy-rules.ts";
import { CONFIG_SCHEMA } from "../models/config-schema.ts";
import { TRUSTED_ONLY_KEYS } from "./trust-boundary-keys.ts";

export type SettingIssue = z.core.$ZodIssue;

/** zod builds an issue for each wrong entry, so a file near the read cap would
 *  cost hundreds of megabytes at each start. */
const MAX_CHECKED_CHARS = 65_536;

/** A setting is at most five levels deep. JSON.stringify takes over half a
 *  second on the tens of thousands of levels that a small file can hold. */
const MAX_CHECKED_DEPTH = 1000;

export const UNCHECKED = "settings could not be checked";

/** What a project file or untrusted options cannot set. The merge lets
 *  `enforcementMode` through only where it is the default already. */
export const NOT_SETTABLE_UNTRUSTED: ReadonlySet<unknown> = new Set([
  ...TRUSTED_ONLY_KEYS,
  "enforcementMode",
]);

/** Settings whose invalid value in a trusted layer is reported by
 *  trusted-degradation.ts or system-one-routing.ts. */
const REPORTED_IF_TRUSTED: ReadonlySet<unknown> = new Set([
  "model",
  "enforcementMode",
  "escalationMode",
  "escalationReviewer",
  "systemOneEscalation",
  "reasoningReviewerAllowStrictness",
  "sessionSteeringStrictness",
  "otherPluginAskStrictness",
  "systemOneDenialReview",
]);

/** How many of an untrusted layer's rules the resolver drops. Undefined when
 *  they are not a list. */
export function droppedUntrustedRules(rules: unknown): number | undefined {
  if (rules === undefined) return 0;
  if (!Array.isArray(rules)) return;
  return countProjectRuleIssues(rules).invalid;
}

/** Whether nothing else reports the issue and the layer may set the key. */
function isNews(
  { code, path }: SettingIssue,
  raw: Record<string, unknown>,
  trusted: boolean,
): boolean {
  const [key, child] = path;
  const isUnknown = code === "unrecognized_keys";
  if (!trusted && NOT_SETTABLE_UNTRUSTED.has(key)) return false;
  switch (key) {
    case undefined:
      return isUnknown;
    case "$schema":
    case "systemOneProvider":
      return false;
    case "policyRules": {
      // An unknown key degrades the config in a trusted layer, and is part of
      // the report on a rule that is dropped.
      const rule = asObjectLike(raw.policyRules)?.[String(child)];
      return (
        !trusted &&
        isUnknown &&
        path.length === 2 &&
        countProjectRuleIssues([rule]).invalid === 0
      );
    }
    case "emergencyBrake":
      return child !== "trustedHosts" || path.length === 2;
    default:
      return isUnknown || !(trusted && REPORTED_IF_TRUSTED.has(key));
  }
}

/** Characters of JSON, or a lower bound once that is over the limit: each value
 *  takes at least one. Throws on deep nesting and on a value that holds itself. */
function jsonLength(raw: unknown): number {
  let values = 0;
  const visit = (value: unknown, depth: number): void => {
    if (depth > MAX_CHECKED_DEPTH) throw new RangeError("nested too deeply");
    values += 1;
    // Object.values alone takes 90 ms on an array of half a million entries.
    const children: unknown[] = Array.isArray(value)
      ? value
      : Object.values(asObjectLike(value) ?? {});
    for (const child of children) {
      if (values > MAX_CHECKED_CHARS) return;
      visit(child, depth + 1);
    }
  };
  visit(raw, 0);
  return values > MAX_CHECKED_CHARS ? values : JSON.stringify(raw).length;
}

/** What zod finds in the layer and nothing else reports, or the text that says
 *  why the layer was not checked. */
export function settingIssues(
  raw: Record<string, unknown>,
  trusted: boolean,
): SettingIssue[] | string {
  try {
    if (jsonLength(raw) > MAX_CHECKED_CHARS)
      return "too large to check for unknown or mistyped settings";
    const issues = CONFIG_SCHEMA.safeParse(raw).error?.issues ?? [];
    return issues.filter((issue) => isNews(issue, raw, trusted));
  } catch {
    // Inline options may have no JSON text, and zod can throw on an object with
    // a `length` key. Neither may stop the server from starting.
    return UNCHECKED;
  }
}
