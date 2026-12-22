import type { z } from "zod";
import { closestName } from "../../../utils/closest-name.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import { countProjectRuleIssues } from "../models/config-policy-rules.ts";
import { CONFIG_SCHEMA, SETTING_NAMES } from "../models/config-schema.ts";
import type { SettingsLayer } from "./loader.ts";
import { TRUSTED_ONLY_KEYS } from "./trust-boundary-keys.ts";

// Every warning is copied into each audit record, and a project file is
// written by the repository.
const MAX_LINES: Readonly<Record<SettingsLayer, number>> = {
  "global config": 8,
  "inline options": 3,
  "project config": 3,
};

/** No setting has a digit and nearly every key does, so a key pasted as a name
 *  is not shown. */
const SHOWN_NAME = /^[A-Za-z_$-]{1,40}$/;

/** Honored in a file but not documented, so neither offered nor unknown. */
const INTERNAL_KEY = "configDegraded";

const TRUSTED_ONLY: ReadonlySet<unknown> = new Set(TRUSTED_ONLY_KEYS);

/** Settings whose invalid value in a trusted layer is reported by
 *  trusted-degradation.ts or system-one-routing.ts. */
const REPORTED_IF_TRUSTED: ReadonlySet<unknown> = new Set([
  "model",
  "enforcementMode",
  "escalationMode",
  "escalationReviewer",
  "systemOneEscalation",
  "systemOneDenialReview",
]);

const EXPECTED_TYPES: Readonly<Record<string, string>> = {
  boolean: "true or false",
  string: "text",
  number: "a number",
  int: "a whole number",
  array: "a list",
  object: "an object",
  record: "an object",
};

type Path = readonly PropertyKey[];
type Issue = z.core.$ZodIssue;

function canShow(name: string): boolean {
  return SHOWN_NAME.test(name) && redactSecrets(name) === name;
}

function settingLabel(path: Path): string {
  return path
    .map((step) =>
      typeof step === "number"
        ? `[${step}]`
        : `.${canShow(String(step)) ? String(step) : "(name not shown)"}`,
    )
    .join("")
    .slice(1);
}

function unknownText(parent: Path, name: string): string {
  const objectPath = parent.filter((step) => typeof step === "string");
  const near = canShow(name)
    ? closestName(name, SETTING_NAMES.get(objectPath.join(".")) ?? [])
    : undefined;
  const hint = near === undefined ? "" : `; did you mean ${near}?`;
  return `unknown setting ${settingLabel([...parent, name])} has no effect${hint}`;
}

/** What the setting should hold. Undefined for a number out of bounds and a
 *  blank text, which the resolver handles as documented. */
function expectedValue(issue: Issue): string | undefined {
  if (issue.code === "invalid_type") return EXPECTED_TYPES[issue.expected];
  if (issue.code !== "invalid_value") return;
  const options = issue.values.map((value) => `"${String(value)}"`);
  return [options.slice(0, -1).join(", "), options.at(-1)]
    .filter(Boolean)
    .join(" or ");
}

/** Whether the resolver keeps the rule at `index`, so that nothing names an
 *  unknown key in it. In a trusted layer such a key degrades the config. */
function isKeptRule(
  rules: unknown,
  index: PropertyKey | undefined,
  trusted: boolean,
): boolean {
  const rule = (rules as Record<PropertyKey, unknown>)[index ?? 0];
  return !trusted && countProjectRuleIssues([rule]).invalid === 0;
}

/** Whether nothing else reports the issue and the layer may set the key. */
function isNews(
  { code, path }: Issue,
  raw: Record<string, unknown>,
  trusted: boolean,
): boolean {
  const [key, child] = path;
  const isUnknown = code === "unrecognized_keys";
  if (!trusted && TRUSTED_ONLY.has(key)) return false;
  switch (key) {
    case undefined:
      return isUnknown;
    case "$schema":
    case "systemOneProvider":
      return false;
    case "policyRules":
      return (
        isUnknown &&
        path.length === 2 &&
        isKeptRule(raw.policyRules, child, trusted)
      );
    case "emergencyBrake":
      return child !== "trustedHosts" || path.length === 2;
    default:
      return isUnknown || !(trusted && REPORTED_IF_TRUSTED.has(key));
  }
}

/** None when zod throws, as it can on an object with a `length` key: a warning
 *  must not stop the server from starting. */
function schemaIssues(raw: Record<string, unknown>): readonly Issue[] {
  try {
    return CONFIG_SCHEMA.safeParse(raw).error?.issues ?? [];
  } catch {
    return [];
  }
}

/** One text per setting of `raw` that is unknown or of the wrong type, unknown
 *  ones first, up to the layer's limit. A text never holds a value. */
export function settingWarnings(
  layer: SettingsLayer,
  raw: Record<string, unknown>,
  trusted: boolean,
): string[] {
  const issues = schemaIssues(raw).filter((issue) =>
    isNews(issue, raw, trusted),
  );
  const unknown = issues.flatMap((issue) =>
    issue.code === "unrecognized_keys"
      ? issue.keys
          .filter((name) => issue.path.length > 0 || name !== INTERNAL_KEY)
          .map((name) => (): string => unknownText(issue.path, name))
      : [],
  );
  const mistyped = issues.flatMap((issue) => {
    const expected = expectedValue(issue);
    return expected === undefined
      ? []
      : [
          (): string =>
            `${settingLabel(issue.path)} is not valid; expected ${expected}`,
        ];
  });
  const problems = [...unknown, ...mistyped];
  const limit = MAX_LINES[layer];
  const named =
    problems.length > limit ? problems.slice(0, limit - 1) : problems;
  const rest = problems.length - named.length;
  return [
    ...named.map((text) => text()),
    ...(rest === 0 ? [] : [`${rest} more settings are unknown or not valid`]),
  ].map((text) => `${layer}: ${text}`);
}
