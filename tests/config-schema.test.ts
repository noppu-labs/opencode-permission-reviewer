import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { configJsonSchema } from "../scripts/write-config-schema.ts";
import { countRuleIssues } from "../src/modules/config/models/config-policy-rules.ts";
import { CONFIG_SCHEMA } from "../src/modules/config/models/config-schema.ts";
import {
  SYSTEM_ONE_PROVIDER_KEYS,
  systemOneProviderIssue,
} from "../src/modules/config/models/system-one-provider-config.ts";
import {
  DEFAULT_CONFIG,
  resolveConfig,
} from "../src/modules/config/services/config.ts";
import { TRUST_BOUNDARY_KEYS } from "../src/modules/config/services/trust-boundary-keys.ts";
import { CONDITION_FLAG_KEYS } from "../src/modules/policy/config-rule-condition.ts";
import { asObjectLike } from "../src/utils/is-record.ts";

type Verdict = "ok" | "type" | "range";
const TYPE_CODES = [
  "invalid_type",
  "invalid_value",
  "invalid_union",
  "unrecognized_keys",
];

/** `type` is what the settings check reports; `range` only marks an editor. */
function verdict(options: unknown): Verdict {
  const issues = CONFIG_SCHEMA.safeParse(options).error?.issues ?? [];
  if (issues.length === 0) return "ok";
  return issues.some(({ code }) => TYPE_CODES.includes(code))
    ? "type"
    : "range";
}

/** `{ a: { b: value } }` for the path `a.b`. */
function at(path: string, value: unknown): Record<string, unknown> {
  const nested = path
    .split(".")
    .reduceRight<unknown>((inner, key) => ({ [key]: inner }), value);
  const options = nested as Record<string, unknown>;
  // An escalation reviewer is dropped whole without a model.
  if (path.startsWith("escalationReviewer.") && !path.endsWith(".model"))
    Object.assign(options.escalationReviewer as object, { model: "a/b" });
  return options;
}

function resolved(path: string, value: unknown): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (inner, key) => asObjectLike(inner)?.[key],
      resolveConfig(at(path, value)),
    );
}

const NUMBERS = [
  "timeoutMs",
  "reviewBudgetMs",
  "maxContextChars",
  "maxPartChars",
  "maxCommandChars",
  "maxEnrichmentChars",
  "maxIntentChars",
  "transcriptMessages",
  "intentMessages",
  "historyMessages",
  "maxSessionDepth",
  "maxParentSessions",
  "confidenceThreshold",
  "systemOneConfidenceThreshold",
  "systemOneReasoningThreshold",
  "systemOneSupportingConfidenceThreshold",
  "systemOneScopeAlignmentThreshold",
  "systemOneIncompleteEvidenceConfidenceThreshold",
  "escalationReviewer.timeoutMs",
  "riskPolicy.minimumConfidence",
];
const OTHER_VALUES = [
  "model",
  "variant",
  "outputFormat",
  "escalationReviewer.model",
  "escalationReviewer.variant",
  "escalationReviewer.outputFormat",
  "systemOneEscalation",
  "reasoningReviewerAllowStrictness",
  "systemOneDenialReview",
  "retainReviewSessions",
  "audit",
  "auditPath",
  "policy",
  "debug",
  "enforcementMode",
  "escalationMode",
  "sessionSteeringStrictness",
  "otherPluginAskStrictness",
  "protectedConfigEscalation",
  "actorProfiles",
  "riskPolicy.allow.low",
  "riskPolicy.allow.medium",
  "riskPolicy.allow.high",
  "riskPolicy.allow.critical",
  "riskPolicy.onInvalidDecision",
  "riskPolicy.onReviewerFailure",
  "repositoryTrust",
  "askDecisions",
  "emergencyBrake.enabled",
  "emergencyBrake.rules.systemDestruction",
  "emergencyBrake.rules.deviceDestruction",
  "emergencyBrake.rules.credentialExport",
  "emergencyBrake.trustedHosts",
];
const CONTAINERS = [
  "escalationReviewer",
  "riskPolicy",
  "riskPolicy.allow",
  "emergencyBrake",
  "emergencyBrake.rules",
];
/** Compared with their own parsers below. */
const OWN_PARSER = ["systemOneProvider", "policyRules"];

const TEXTS = [
  "",
  "x",
  "5000",
  "json_schema",
  "text",
  "standard",
  "reasoning-first",
  "strict",
  "balanced",
  "permissive",
  "observe",
  "enforce",
  "manual",
  "deny",
  "allow",
  "trusted",
  "untrusted",
  "unknown",
  "/a/b",
  "~/b",
  "p/m",
  "a.example.com",
];
const NOT_OBJECTS = [true, false, null, 0, 0.75, 1, 7, 5000, 60_000, 5.5, -1];
const POOL: unknown[] = [
  ...NOT_OBJECTS,
  ...TEXTS,
  [],
  ["high"],
  ["high", "medium", "low", "unknown"],
  ["high", "x"],
  ["a.example.com"],
  [3],
  {},
  { a: "operator" },
  ...["read-only", "validation", "workspace", "reviewer", "unknown"].map(
    (profile) => ({ a: profile }),
  ),
  { a: "operator", b: "x" },
];

/** Whether the resolver moved the number to a bound, not to the default. */
function isClamped(path: string, value: number): boolean {
  return [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER].some(
    (far) => resolved(path, value) === resolved(path, far),
  );
}

/** `type` exactly when the resolver drops the value for its type. It also moves
 *  a number out of bounds to a bound and takes a blank text as absent, which
 *  the schema marks at most as out of range. */
function expectedVerdict(path: string, value: unknown): Verdict {
  if (isDeepStrictEqual(resolved(path, value), value)) return "ok";
  if (value === "" && path === "policy") return "ok";
  if (value === "" && path.endsWith("variant")) return "range";
  const clamped =
    typeof value === "number" &&
    NUMBERS.includes(path) &&
    isClamped(path, value);
  return clamped ? "range" : "type";
}

/** The format of a model, a path or a host has its own report. */
function hasOwnFormat(path: string, value: unknown): boolean {
  if (path === "emergencyBrake.trustedHosts")
    return Array.isArray(value) && value.length > 0;
  return (
    typeof value === "string" &&
    ["model", "auditPath", "escalationReviewer.model"].includes(path)
  );
}

describe("the schema and the resolver agree", () => {
  test("on the names of the settings", () => {
    expect(Object.keys(CONFIG_SCHEMA.shape).sort()).toEqual(
      ["$schema", ...TRUST_BOUNDARY_KEYS].sort(),
    );
    const covered = [...NUMBERS, ...OTHER_VALUES, ...OWN_PARSER].map(
      (path) => path.split(".")[0],
    );
    expect(new Set(covered)).toEqual(new Set(TRUST_BOUNDARY_KEYS));
  });

  test.each([...NUMBERS, ...OTHER_VALUES])(
    "on which values %s keeps",
    (path) => {
      for (const value of POOL) {
        if (hasOwnFormat(path, value)) continue;
        const seen = verdict(at(path, value));
        expect([path, value, seen]).toEqual([
          path,
          value,
          expectedVerdict(path, value),
        ]);
      }
    },
  );

  test.each(NUMBERS)("on the bounds of %s", (path) => {
    const low = resolved(path, Number.MIN_SAFE_INTEGER) as number;
    const high = resolved(path, Number.MAX_SAFE_INTEGER) as number;
    const step = resolved(path, low + 0.001) === low + 0.001 ? 0.001 : 1;
    expect(low).toBeLessThan(high);
    expect(verdict(at(path, low))).toBe("ok");
    expect(verdict(at(path, high))).toBe("ok");
    expect(verdict(at(path, low - step))).toBe("range");
    expect(verdict(at(path, high + step))).toBe("range");
    expect(verdict(at(path, 1e300))).toBe("range");
  });

  test("accepts true, false and ask for an emergency brake rule", () => {
    for (const value of [true, false, "ask"])
      expect([
        value,
        verdict(at("emergencyBrake.rules.credentialExport", value)),
      ]).toEqual([value, "ok"]);
    expect(verdict(at("emergencyBrake.rules.credentialExport", "aks"))).toBe(
      "type",
    );
  });

  test.each(CONTAINERS)("that %s must be an object", (path) => {
    for (const value of [...NOT_OBJECTS, ...TEXTS, []]) {
      expect([value, verdict(at(path, value))]).toEqual([value, "type"]);
      expect(resolved(path, value)).toEqual(resolved(path, {}));
    }
  });

  const RULE = { id: "a", source: "global", effect: "deny", reason: "r" };
  const badRules: unknown[] = [
    ...NOT_OBJECTS,
    "x",
    [],
    {},
    ...["id", "source", "effect", "reason"].flatMap((key) =>
      [undefined, 3, "", null].map((value) => ({ ...RULE, [key]: value })),
    ),
    { ...RULE, source: "x" },
    { ...RULE, effect: "x" },
    ...[
      null,
      3,
      "x",
      [],
      { foo: true },
      { always: false },
      { deletion: false },
      { deletion: "yes" },
      { actionClass: [] },
      { actionClass: ["x"] },
      { actionClass: "network" },
      { actorProfile: ["x"] },
      { repositoryTrust: ["x"] },
    ].map((when) => ({ ...RULE, when })),
  ];
  const goodRules: unknown[] = [
    ...["builtin", "global", "project", "inline"].map((source) => ({
      ...RULE,
      source,
    })),
    ...["review", "manual", "deny", "allow"].map((effect) => ({
      ...RULE,
      effect,
    })),
    ...[
      { always: true },
      { actionClass: ["network", "destruction"] },
      { actorProfile: ["read-only"], repositoryTrust: ["untrusted"] },
      ...CONDITION_FLAG_KEYS.map((flag) => ({ [flag]: true })),
    ].map((when) => ({ ...RULE, when })),
  ];

  test("on which policy rules are valid", () => {
    for (const rule of badRules) {
      expect([rule, countRuleIssues([rule])]).toEqual([
        rule,
        { invalid: 1, unknownKey: 0 },
      ]);
      expect(verdict({ policyRules: [rule] })).not.toBe("ok");
    }
    for (const rule of goodRules) {
      expect([rule, countRuleIssues([rule])]).toEqual([
        rule,
        { invalid: 0, unknownKey: 0 },
      ]);
      expect([rule, verdict({ policyRules: [rule] })]).toEqual([rule, "ok"]);
    }
  });

  test("the schema alone cannot tell two invalid conditions", () => {
    for (const when of [{}, { always: true, deletion: true }]) {
      expect(countRuleIssues([{ ...RULE, when }]).invalid).toBe(1);
      expect(verdict({ policyRules: [{ ...RULE, when }] })).toBe("ok");
    }
  });

  test("a System One provider of the wrong shape is one its parser refuses", () => {
    const full = {
      providerID: "p",
      modelIDs: ["m"],
      baseURL: "https://a.example.com",
      apiKeyEnv: "A_KEY",
      allowInsecureHTTP: true,
    };
    expect(systemOneProviderIssue(full)).toBeUndefined();
    expect(verdict({ systemOneProvider: full })).toBe("ok");
    const bad = [
      ...NOT_OBJECTS,
      "x",
      [],
      {},
      { ...full, foo: 1 },
      { ...full, modelIDs: [] },
      ...Object.keys(full).map((key) => ({ ...full, [key]: 3 })),
    ];
    for (const systemOneProvider of bad) {
      expect(systemOneProviderIssue(systemOneProvider)).toBeDefined();
      expect(verdict({ systemOneProvider })).not.toBe("ok");
    }
  });
});

describe("the published JSON Schema", () => {
  const schema = configJsonSchema();
  const properties = (schema.properties ?? {}) as Record<
    string,
    Record<string, unknown>
  >;

  test("allows what the file allows: every setting, $schema and trailing commas", () => {
    expect(schema).toMatchObject({
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      additionalProperties: false,
      allowTrailingCommas: true,
    });
    expect(schema.required).toBeUndefined();
    expect(Object.keys(properties)).toEqual(Object.keys(CONFIG_SCHEMA.shape));
  });

  test('describes "session" as the reviewer model', () => {
    expect(verdict({ model: "session" })).toBe("ok");
    expect(properties.model).toMatchObject({
      description:
        'Reviewer model, as provider/model, or "session" for the model of the main session',
    });
  });

  test("describes every setting and gives its default", () => {
    for (const [key, property] of Object.entries(properties)) {
      expect([key, typeof property.description]).toEqual([key, "string"]);
      if (key === "$schema" || key === "variant") continue;
      expect([key, property.default]).toEqual([
        key,
        DEFAULT_CONFIG[key as keyof typeof DEFAULT_CONFIG],
      ]);
    }
    // The variant's default follows the model it is sent to.
    expect(properties.variant?.default).toBeUndefined();
    expect(properties.variant?.description).toBe(
      'Reasoning variant passed to OpenCode. Without one, a fixed model gets "medium" and the session\'s model gets none',
    );
  });

  test("offers the values of a closed set, a rule's action classes among them", () => {
    expect(properties.outputFormat?.enum).toEqual(["json_schema", "text"]);
    expect(properties.timeoutMs).toMatchObject({
      type: "integer",
      minimum: 5000,
      maximum: 600_000,
    });
    expect(JSON.stringify(properties.policyRules)).toContain(
      '"privilege-escalation"',
    );
  });

  test("offers true, false and ask for each brake rule", () => {
    const rules = (
      properties.emergencyBrake as {
        properties: { rules: { properties: Record<string, unknown> } };
      }
    ).properties.rules.properties;
    for (const rule of [
      "systemDestruction",
      "deviceDestruction",
      "credentialExport",
    ])
      expect([rule, rules[rule]]).toEqual([
        rule,
        {
          anyOf: [{ type: "boolean" }, { type: "string", const: "ask" }],
        },
      ]);
  });

  test("holds the System One provider fields its parser knows", () => {
    const fields = properties.systemOneProvider?.properties ?? {};
    expect(Object.keys(fields)).toEqual([...SYSTEM_ONE_PROVIDER_KEYS]);
  });

  test("requires a rule's source and says which value each file uses", () => {
    expect(properties.policyRules).toMatchObject({
      items: {
        required: ["id", "source", "effect", "reason"],
        properties: {
          source: {
            description:
              'Where the rule is written: "global" in the global file, "project" in a project file, "inline" in plugin options',
          },
        },
      },
    });
  });

  test("holds nothing of the machine it is built on", () => {
    expect(JSON.stringify(schema)).not.toContain(homedir());
  });
});
