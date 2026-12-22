import { closestName } from "../../../utils/closest-name.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import { SETTING_NAMES } from "../models/config-schema.ts";
import type { SettingsLayer } from "./loader.ts";
import {
  droppedUntrustedRules,
  NOT_SETTABLE_UNTRUSTED,
  type SettingIssue,
  settingIssues,
  UNCHECKED,
} from "./setting-issues.ts";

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

function unknownText(parent: Path, name: string, trusted: boolean): string {
  const objectPath = parent.filter((step) => typeof step === "string");
  const near = canShow(name)
    ? closestName(name, SETTING_NAMES.get(objectPath.join(".")) ?? [])
    : undefined;
  const isUseful =
    near !== undefined && (trusted || !NOT_SETTABLE_UNTRUSTED.has(near));
  const hint = isUseful ? `; did you mean ${near}?` : "";
  return `unknown setting ${settingLabel([...parent, name])} has no effect${hint}`;
}

/** What the setting should hold. Undefined for a number out of bounds and a
 *  blank text, which the resolver handles as documented. */
function expectedValue(issue: SettingIssue): string | undefined {
  if (issue.code === "invalid_type") return EXPECTED_TYPES[issue.expected];
  if (issue.code !== "invalid_value") return;
  const options = issue.values.map((value) => `"${String(value)}"`);
  return [options.slice(0, -1).join(", "), options.at(-1)]
    .filter(Boolean)
    .join(" or ");
}

/** Untrusted inline rules that are dropped. Trusted options and both files
 *  have their own report of these. */
function droppedRulesText(rules: unknown): string[] {
  const count = droppedUntrustedRules(rules);
  if (count === undefined) return ["policyRules is not valid; expected a list"];
  if (count === 0) return [];
  return count === 1
    ? ["1 policyRules entry is not valid and was ignored"]
    : [`${count} policyRules entries are not valid and were ignored`];
}

/** One text per setting of `raw` that is unknown or of the wrong type, up to
 *  the layer's limit: dropped rules, then unknown ones, then the rest. A text
 *  never holds a value. */
export function settingWarnings(
  layer: SettingsLayer,
  raw: Record<string, unknown>,
  trusted: boolean,
): string[] {
  const issues = settingIssues(raw, trusted);
  const rules =
    layer === "inline options" && !trusted && issues !== UNCHECKED
      ? droppedRulesText(raw.policyRules)
      : [];
  if (typeof issues === "string")
    return [...rules, issues].map((text) => `${layer}: ${text}`);
  const unknown = issues.flatMap((issue) =>
    issue.code === "unrecognized_keys"
      ? issue.keys
          .filter((name) => issue.path.length > 0 || name !== INTERNAL_KEY)
          .map((name) => (): string => unknownText(issue.path, name, trusted))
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
  const problems = [
    ...rules.map((text) => (): string => text),
    ...unknown,
    ...mistyped,
  ];
  const limit = MAX_LINES[layer];
  const named =
    problems.length > limit ? problems.slice(0, limit - 1) : problems;
  const rest = problems.length - named.length;
  return [
    ...named.map((text) => text()),
    ...(rest === 0 ? [] : [`${rest} more settings are unknown or not valid`]),
  ].map((text) => `${layer}: ${text}`);
}
