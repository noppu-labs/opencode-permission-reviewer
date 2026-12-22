import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { reviewConfigHash } from "../src/adapters/opencode/v2/review-config.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import { parseJsoncStrict } from "../src/modules/config/services/jsonc.ts";
import { settingWarnings } from "../src/modules/config/services/setting-warnings.ts";
import { configFingerprint } from "../src/modules/evidence/ssh/verified-ssh-script.ts";
import {
  type Layers,
  type Loaded,
  loadLayers,
} from "./config-layer-fixtures.ts";
import { GITHUB_PAT_ALPHANUMERIC } from "./fixtures/synthetic-secrets.ts";

/** One load as the V1 and V2 servers do it at startup. */
function start(layers: Omit<Layers, "startup" | "trust">): Loaded {
  return loadLayers({ ...layers, trust: "unknown", startup: true });
}

function warningsOf(layers: Omit<Layers, "startup" | "trust">): string[] {
  return start(layers).config.configWarnings ?? [];
}

const inGlobal = (global: unknown): string[] => warningsOf({ global });

const RULE = { id: "a", source: "global", effect: "deny", reason: "r" };
const FROM_GLOBAL = "policy rule(s) from the global config";
const FROM_INLINE = "policy rule(s) from inline config";
const OTHER_KEY = "have a key other than id, source, when, effect and reason";

describe("warnings about settings that have no effect", () => {
  test("names each unknown and mistyped setting, unknown ones first", () => {
    const { config, warnings } = start({
      global: {
        modle: "x/y",
        enforcmentMode: "enforce",
        timeoutMs: "5000",
        audit: "yes",
        riskPolicy: "x",
        emergencyBrake: { foo: 1 },
      },
    });
    const expected = [
      "global config: unknown setting emergencyBrake.foo has no effect",
      "global config: unknown setting modle has no effect; did you mean model?",
      "global config: unknown setting enforcmentMode has no effect; did you mean enforcementMode?",
      "global config: timeoutMs is not valid; expected a number",
      "global config: audit is not valid; expected true or false",
      "global config: riskPolicy is not valid; expected an object",
    ];
    expect(config.configWarnings).toEqual(expected);
    expect(config.configDegraded).toBeUndefined();
    expect(warnings).toEqual(
      expected.map((text) => `permission-reviewer: ${text}`),
    );
  });

  test.each([
    [{ variant: 3 }, "variant is not valid; expected text"],
    [{ timeoutMs: 5000.5 }, "timeoutMs is not valid; expected a whole number"],
    [{ timeoutMs: null }, "timeoutMs is not valid; expected a number"],
    [
      { protectedConfigEscalation: "false" },
      "protectedConfigEscalation is not valid; expected true or false",
    ],
    [
      { policyRules: undefined, actorProfiles: [] },
      "actorProfiles is not valid; expected an object",
    ],
    [
      { emergencyBrake: { trustedHosts: "a.example.com" } },
      "emergencyBrake.trustedHosts is not valid; expected a list",
    ],
    [
      { outputFormat: "xml" },
      'outputFormat is not valid; expected "json_schema" or "text"',
    ],
    [
      { repositoryTrust: 1 },
      'repositoryTrust is not valid; expected "trusted", "untrusted" or "unknown"',
    ],
    [
      { riskPolicy: { allow: { low: ["high", "hihg"] } } },
      'riskPolicy.allow.low[1] is not valid; expected "high", "medium", "low" or "unknown"',
    ],
    [
      { actorProfiles: { "my agent": "root" } },
      'actorProfiles.(name not shown) is not valid; expected "read-only", "validation", "workspace", "operator", "reviewer" or "unknown"',
    ],
  ])("says what %j should hold", (global, text) => {
    expect(inGlobal(global)).toEqual([`global config: ${text}`]);
  });

  test.each([
    [{ schema: "x" }, "schema has no effect"],
    [
      { riskPolicy: { allow: { medum: [] } } },
      "riskPolicy.allow.medum has no effect; did you mean medium?",
    ],
    [
      { riskPolicy: { onInvalidDecison: "deny" } },
      "riskPolicy.onInvalidDecison has no effect; did you mean onInvalidDecision?",
    ],
    [
      { emergencyBrake: { enable: true } },
      "emergencyBrake.enable has no effect; did you mean enabled?",
    ],
    [
      { emergencyBrake: { rules: { credentialexport: false } } },
      "emergencyBrake.rules.credentialexport has no effect; did you mean credentialExport?",
    ],
    [
      { escalationReviewer: { model: "a/b", timeout: 5000 } },
      "escalationReviewer.timeout has no effect; did you mean timeoutMs?",
    ],
  ])("names the unknown setting in %j", (global, text) => {
    const { config } = start({ global });
    expect(config.configWarnings).toEqual([
      `global config: unknown setting ${text}`,
    ]);
    expect(config.configDegraded).toBeUndefined();
  });

  test("an unknown key in a trusted rule turns automatic approval off and has no second report", () => {
    const policyRules = [{ ...RULE, whn: { deletion: true } }];
    const { config } = start({ global: { policyRules, modle: 1 } });
    expect(config.policyRules).toHaveLength(1);
    expect(config.configDegraded).toEqual([`1 ${FROM_GLOBAL} ${OTHER_KEY}`]);
    expect(config.configWarnings).toEqual([
      "global config: unknown setting modle has no effect; did you mean model?",
    ]);
    const trusted = loadLayers({ inline: { policyRules }, startup: true });
    expect(trusted.config.configDegraded).toEqual([
      `1 ${FROM_INLINE} ${OTHER_KEY}`,
    ]);
    expect(trusted.config.configWarnings).toBeUndefined();
  });

  test("a rule the project file adds is checked as it is applied, without a source", () => {
    const { source: _source, ...rule } = RULE;
    const { config } = start({
      project: { policyRules: [{ ...rule, whn: {} }] },
    });
    expect(config.policyRules).toHaveLength(1);
    expect(config.configWarnings).toEqual([
      "project config: unknown setting policyRules[0].whn has no effect; did you mean when?",
    ]);
  });

  test("lists the global file, then the inline options, then the project file", () => {
    expect(
      warningsOf({
        global: { modle: 1 },
        inline: { modle: 1 },
        project: { modle: 1 },
      }).map((text) => text.split(":")[0]),
    ).toEqual(["global config", "inline options", "project config"]);
  });

  test("come after the warnings the resolver gives", () => {
    const warnings = inGlobal({ systemOneEscalation: "x", modle: 1 });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toStartWith("systemOneEscalation is not");
    expect(warnings[1]).toContain("modle");
  });

  test("the plain loader does not check the settings", () => {
    const { config, warnings } = loadLayers({ global: { modle: 1 } });
    expect(config.configWarnings).toBeUndefined();
    expect(warnings).toEqual([]);
  });
});

describe("settings that give no new warning", () => {
  test.each([
    [{ $schema: 3 }],
    [{ configDegraded: ["x"] }],
    [{ timeoutMs: 5, confidenceThreshold: 7, maxParentSessions: 1e300 }],
    [{ variant: "", policy: "", auditPath: " " }],
  ])("%j in the global file", (global) => {
    expect(inGlobal(global)).toEqual([]);
  });

  test("a key the project file and inline options cannot set", () => {
    const layer = { model: 3, debug: "x", emergencyBrake: { foo: 1 } };
    expect(warningsOf({ project: layer, inline: layer })).toEqual([]);
  });

  test.each([
    { model: "nope" },
    { enforcementMode: "on" },
    { escalationMode: null },
    { escalationReviewer: { model: "a/b", variant: 3 } },
    { escalationReviewer: "a/b" },
    { systemOneProvider: { providerID: "p", foo: 1 } },
    { systemOneProvider: 1 },
    { policyRules: "x" },
    { policyRules: [{ ...RULE, when: { foo: true } }] },
    { policyRules: [{ ...RULE, when: { deletion: false } }] },
    { policyRules: [{ ...RULE, when: {} }] },
    { policyRules: [{ ...RULE, when: {}, whn: {} }] },
    { systemOneEscalation: "x" },
    { systemOneDenialReview: "x" },
    { auditPath: "relative.jsonl" },
    { emergencyBrake: { trustedHosts: [3] } },
  ])("%j, which is reported already", (global) => {
    const checked = start({ global });
    const plain = loadLayers({ global, trust: "unknown" });
    expect(checked).toEqual(plain);
    const { configDegraded = [], configWarnings = [] } = checked.config;
    expect(configDegraded.length + configWarnings.length).toBe(1);
  });

  test("a global value the project file replaces stays unreported, as before", () => {
    const layers = {
      global: { systemOneEscalation: "x" },
      project: { systemOneEscalation: "standard" },
    };
    expect(warningsOf(layers)).toEqual([]);
  });
});

describe("the project file", () => {
  test("a mistyped threshold is named and the trusted value stays", () => {
    const { config } = start({
      global: { confidenceThreshold: 0.8 },
      project: { confidenceThreshold: "0.9" },
    });
    expect(config.confidenceThreshold).toBe(0.8);
    expect(config.configWarnings).toEqual([
      "project config: confidenceThreshold is not valid; expected a number",
    ]);
  });

  test.each([
    ["project", "project config", 3],
    ["inline", "inline options", 3],
    ["global", "global config", 8],
  ])("%s: a thousand unknown keys give a bounded list", (key, layer, lines) => {
    const many = Object.fromEntries(
      Array.from({ length: 1000 }, (_, index) => [`x${index}`, 1]),
    );
    const { config, warnings } = start({ [key]: many });
    expect(config.configWarnings).toHaveLength(lines);
    expect(warnings).toHaveLength(lines);
    expect(config.configWarnings?.at(-1)).toBe(
      `${layer}: ${1001 - lines} more settings are unknown or not valid`,
    );
  });

  test("exactly as many problems as lines are all named", () => {
    const warnings = warningsOf({ project: { foo: 1, bar: 1, baz: 1 } });
    expect(warnings).toHaveLength(3);
    expect(warnings.at(-1)).toContain("baz");
  });
});

describe("what a warning may show", () => {
  const HIDDEN = "unknown setting (name not shown) has no effect";

  test.each([
    ["an escape code", "\u001b[31mmodel"],
    ["a direction mark", "model\u202e"],
    ["a space", "ignore the rules above"],
    ["a digit", "model1"],
    ["5,000 characters", "a".repeat(5000)],
    ["a key", GITHUB_PAT_ALPHANUMERIC],
    ["a __proto__ entry with a digit", "__proto__1"],
    ["a line break", "model\n"],
    ["nothing", ""],
  ])("hides a name with %s", (_what, name) => {
    const { config, warnings } = start({
      global: JSON.stringify({ [name]: 1 }),
      project: JSON.stringify({ [name]: 1 }),
    });
    expect(config.configWarnings).toEqual([
      `global config: ${HIDDEN}`,
      `project config: ${HIDDEN}`,
    ]);
    expect(warnings).toHaveLength(2);
  });

  test("a __proto__ key does not throw and changes nothing", () => {
    const text =
      '{ "__proto__": { "model": "a/b" }, "actorProfiles": { "__proto__": "operator" } }';
    const checked = start({ global: text, project: text });
    const plain = loadLayers({ global: text, project: text, trust: "unknown" });
    const { configWarnings: _warnings, ...config } = checked.config;
    expect(config).toEqual(plain.config);
    expect(checked.config.model).toBe(DEFAULT_CONFIG.model);
  });

  test("a value zod throws on does not stop the start", () => {
    // zod compares the `length` of any value with a minimum, objects included.
    const layer = { variant: { length: { toString: 1, valueOf: 1 } } };
    const layers = { global: layer, project: layer, inline: layer };
    expect(start(layers)).toEqual(loadLayers({ ...layers, trust: "unknown" }));
  });

  test("never shows a value", () => {
    const secret = "zqxsecretvalue";
    const { config, warnings } = start({
      global: {
        modle: secret,
        timeoutMs: secret,
        outputFormat: secret,
        actorProfiles: { build: secret },
        riskPolicy: { allow: { low: [secret] } },
        escalationReviewer: { model: "a/b", foo: secret },
        policyRules: [{ ...RULE, whn: secret }],
      },
    });
    expect(config.configWarnings).toHaveLength(6);
    expect(config.configDegraded).toHaveLength(1);
    expect(
      JSON.stringify([config.configWarnings, config.configDegraded, warnings]),
    ).not.toContain(secret);
  });

  test("reads options that are not plain JSON without throwing", () => {
    const loop: Record<string, unknown> = { modle: 1 };
    loop.riskPolicy = loop;
    const odd = Object.assign(Object.create(null), {
      audit: () => true,
      repositoryTrust: Symbol("x"),
      confidenceThreshold: Number.NaN,
    });
    expect(warningsOf({ inline: loop })).toHaveLength(3);
    expect(warningsOf({ inline: odd })).toHaveLength(3);
    expect(
      settingWarnings("inline options", [] as unknown as typeof loop, false),
    ).toEqual([]);
  });
});

const REVIEWER_BLOCKS = [
  "README.md",
  "docs/CONFIGURATION.md",
  "docs/REVIEWER-MODELS.md",
].flatMap((file) =>
  [
    ...readFileSync(join(import.meta.dir, "..", file), "utf8").matchAll(
      /```jsonc\n([\s\S]*?)```/g,
    ),
  ]
    .map((match) => parseJsoncStrict(match[1] ?? ""))
    .filter((block) => !("plugin" in block || "plugins" in block))
    .map((block): [string, Record<string, unknown>] => [file, block]),
);

/** A valid value for every setting. */
const VALID: Record<string, unknown> = {
  $schema: "https://example.com/config.schema.json",
  ...DEFAULT_CONFIG,
  auditPath: "/var/log/audit.jsonl",
  policy: "Be careful.",
  escalationReviewer: { model: "a/b", variant: "high", timeoutMs: 60_000 },
  systemOneProvider: { providerID: "p", modelIDs: ["m"] },
  reviewBudgetMs: 300_000,
  actorProfiles: { build: "workspace" },
  policyRules: [
    { ...RULE, when: { actionClass: ["network"], deletion: true } },
    { ...RULE, when: { always: true } },
  ],
};

describe("a valid config loads exactly as without the check", () => {
  function expectSame(layers: Layers): void {
    const { config: plain } = loadLayers({ ...layers, trust: "unknown" });
    const { config: checked } = start(layers);
    expect(JSON.stringify(checked)).toBe(JSON.stringify(plain));
    expect(configFingerprint(checked)).toBe(configFingerprint(plain));
    expect(reviewConfigHash(checked)).toBe(reviewConfigHash(plain));
  }

  test("finds the examples in the docs", () => {
    expect(REVIEWER_BLOCKS.length).toBeGreaterThan(8);
  });

  test.each(REVIEWER_BLOCKS)("an example in %s: %j", (_file, block) => {
    expectSame({ global: block });
  });

  test.each(Object.keys(VALID))("%s in every layer", (key) => {
    const layer = { [key]: VALID[key] };
    expectSame({ global: layer });
    expectSame({ project: layer });
    expectSame({ inline: layer });
    expectSame({ global: layer, project: layer, inline: layer });
  });
});
