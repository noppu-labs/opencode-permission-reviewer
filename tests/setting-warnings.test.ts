import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { reviewConfigHash } from "../src/adapters/opencode/v2/review-config.ts";
import {
  CONFIG_SCHEMA,
  SETTING_NAMES,
} from "../src/modules/config/models/config-schema.ts";
import { SYSTEM_ONE_PROVIDER_KEYS } from "../src/modules/config/models/system-one-provider-config.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import { parseJsoncStrict } from "../src/modules/config/services/jsonc.ts";
import { settingWarnings } from "../src/modules/config/services/setting-warnings.ts";
import { configFingerprint } from "../src/modules/evidence/ssh/verified-ssh-script.ts";
import { CONDITION_FLAG_KEYS } from "../src/modules/policy/config-rule-condition.ts";
import { asObjectLike } from "../src/utils/is-record.ts";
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
      { emergencyBrake: { rules: { credentialExport: "aks" } } },
      'emergencyBrake.rules.credentialExport is not valid; expected true, false or "ask"',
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
    const layer = {
      model: 3,
      debug: "x",
      emergencyBrake: { foo: 1 },
      enforcementMode: "on",
    };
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
    { reasoningReviewerAllowStrictness: "x" },
    { sessionSteeringStrictness: "x" },
    { otherPluginAskStrictness: "x" },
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

  test("shows every known name, in every layer", () => {
    const inRiskPolicy = SETTING_NAMES.get("riskPolicy") ?? [];
    for (const name of new Set([...SETTING_NAMES.values()].flat())) {
      // Known, but not at this place.
      const [path, layer] = inRiskPolicy.includes(name)
        ? [name, { [name]: 1 }]
        : [`riskPolicy.${name}`, { riskPolicy: { [name]: 1 } }];
      for (const trusted of [true, false])
        expect(
          settingWarnings("project config", layer, trusted)[0],
        ).toStartWith(`project config: unknown setting ${path} has no effect`);
    }
  });

  test.each([
    "systemOneIncompleteEvidenceConfidenceTreshold",
    "systemOneIncompleteEvidenceConfidenceThresholdss",
  ])("%s gets the longest name as a suggestion", (name) => {
    const known = "systemOneIncompleteEvidenceConfidenceThreshold";
    for (const layer of ["global", "project"])
      expect(warningsOf({ [layer]: { [name]: 1, [known]: "0.9" } })).toEqual([
        `${layer} config: unknown setting ${name} has no effect; did you mean ${known}?`,
        `${layer} config: ${known} is not valid; expected a number`,
      ]);
  });

  test.each([["Reviewer-is-off"], ["foo_bar"], ["$foo"]])(
    "a project file or inline options show %s only when it is all letters",
    (name) => {
      const layer = { [name]: 1 };
      expect(warningsOf({ project: layer, inline: layer })).toEqual([
        `inline options: ${HIDDEN}`,
        `project config: ${HIDDEN}`,
      ]);
      expect(inGlobal(layer)[0]).toStartWith(
        `global config: unknown setting ${name} has no effect`,
      );
    },
  );

  test("a __proto__ key does not throw and changes nothing", () => {
    const text =
      '{ "__proto__": { "model": "a/b" }, "actorProfiles": { "__proto__": "operator" } }';
    const checked = start({ global: text, project: text });
    const plain = loadLayers({ global: text, project: text, trust: "unknown" });
    const { configWarnings: _warnings, ...config } = checked.config;
    expect(config).toEqual(plain.config);
    expect(checked.config.model).toBe(DEFAULT_CONFIG.model);
  });

  test("a value zod throws on does not stop the start, and is the layer's only line", () => {
    // zod compares the `length` of any value with a minimum, objects included.
    const layer = {
      variant: { length: { toString: 1, valueOf: 1 } },
      modle: 1,
      policyRules: [],
    };
    const layers = { global: layer, project: layer, inline: layer };
    const { configWarnings, ...config } = start(layers).config;
    expect(config).toEqual(loadLayers({ ...layers, trust: "unknown" }).config);
    expect(configWarnings).toEqual([
      "global config: settings could not be checked",
      "inline options: settings could not be checked",
      "project config: settings could not be checked",
    ]);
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
    expect(warningsOf({ inline: loop })).toEqual([
      "inline options: settings could not be checked",
    ]);
    expect(warningsOf({ inline: { toJSON: () => undefined } })).toEqual([
      "inline options: settings could not be checked",
    ]);
    expect(warningsOf({ inline: odd })).toHaveLength(3);
    expect(
      settingWarnings("inline options", [] as unknown as typeof loop, false),
    ).toEqual([]);
  });
});

describe("invalid policy rules in inline options", () => {
  const { source: _source, ...UNTAGGED } = RULE;
  const ONE = "1 policyRules entry is not valid and was ignored";
  const NOT_A_LIST = "policyRules is not valid; expected a list";

  test.each([
    [[{ ...UNTAGGED, effect: "dney" }], ONE],
    [[3], ONE],
    [[null], ONE],
    [[{ ...UNTAGGED, when: { foo: 1 } }], ONE],
    [[{ ...UNTAGGED, when: {} }], ONE],
    [[{ ...UNTAGGED, when: { always: true, deletion: true } }], ONE],
    [[{ ...UNTAGGED, reason: undefined, whn: {} }], ONE],
    [[3, UNTAGGED, {}], "2 policyRules entries are not valid and were ignored"],
    ["x", NOT_A_LIST],
    [null, NOT_A_LIST],
    [{}, NOT_A_LIST],
  ])("%j gives one line", (policyRules, text) => {
    const { config } = start({ inline: { policyRules } });
    expect(config.configWarnings).toEqual([`inline options: ${text}`]);
    expect(config.configDegraded).toBeUndefined();
  });

  test.each([
    [undefined],
    [[]],
    [[UNTAGGED]],
    [[{ ...UNTAGGED, source: "nope" }]],
    [[{ ...UNTAGGED, when: { always: true } }]],
  ])("%j gives none, because the loader applies it", (policyRules) => {
    const { config } = start({ inline: { policyRules } });
    expect(config.policyRules).toHaveLength(policyRules?.length ?? 0);
    expect(config.configWarnings).toBeUndefined();
  });

  test.each(["review", "manual", "deny", "allow"])(
    "a %s rule with an unknown key is kept, and the key is named",
    (effect) => {
      const policyRules = [{ ...UNTAGGED, effect, whn: { deletion: true } }];
      const { config } = start({ inline: { policyRules } });
      expect(config.policyRules).toHaveLength(1);
      expect(config.configWarnings).toEqual([
        "inline options: unknown setting policyRules[0].whn has no effect; did you mean when?",
      ]);
      expect(config.configDegraded).toBeUndefined();
    },
  );

  test("are named before the other problems, so the limit cannot hide them", () => {
    const inline = { policyRules: [3], foo: 1, bar: 1, baz: 1 };
    const warnings = warningsOf({ inline });
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toBe(`inline options: ${ONE}`);
  });

  test("trusted options and the files keep the one report they have", () => {
    const layer = { policyRules: [3] };
    const trusted = loadLayers({ inline: layer, startup: true });
    expect(trusted.config.configWarnings).toBeUndefined();
    expect(trusted.config.configDegraded).toHaveLength(1);
    for (const layers of [{ global: layer }, { project: layer }])
      expect(start(layers)).toEqual(
        loadLayers({ ...layers, trust: "unknown" }),
      );
  });
});

describe("a name a project file or inline options cannot set", () => {
  test.each([["retainReviewSession"], ["enforcmentMode"], ["modle"]])(
    "%s is unknown there, without a suggestion",
    (name) => {
      const text = `unknown setting ${name} has no effect`;
      const layer = { [name]: true };
      expect(warningsOf({ inline: layer, project: layer })).toEqual([
        `inline options: ${text}`,
        `project config: ${text}`,
      ]);
      expect(inGlobal(layer)[0]).toStartWith(`global config: ${text}; did you`);
    },
  );

  test.each([
    [{ repositoryTrust: "yes" }, '"untrusted"'],
    [{ systemOneEscalation: "x" }, '"standard"'],
    [{ reasoningReviewerAllowStrictness: "x" }, '"strict"'],
    [{ sessionSteeringStrictness: "x" }, '"strict"'],
    [{ otherPluginAskStrictness: "x" }, '"strict"'],
    [{ systemOneDenialReview: "x" }, "false"],
  ])("%j is not told a value they cannot set", (layer, value) => {
    const text = `${Object.keys(layer)[0]} is not valid; expected ${value}`;
    expect(warningsOf({ inline: layer, project: layer })).toEqual([
      `inline options: ${text}`,
      `project config: ${text}`,
    ]);
  });

  test("one they can set is still suggested", () => {
    expect(warningsOf({ project: { escalationMod: "deny" } })).toEqual([
      "project config: unknown setting escalationMod has no effect; did you mean escalationMode?",
    ]);
  });
});

describe("a layer that is too large to check", () => {
  const LIMIT = 65_536;
  const TOO_LARGE = "too large to check for unknown or mistyped settings";

  /** A layer with one unknown key and a JSON text of `length` characters. */
  function layerOf(length: number): Record<string, unknown> {
    const empty = JSON.stringify({ modle: "" }).length;
    return { modle: "a".repeat(length - empty) };
  }

  /** The warnings, and how often zod saw a layer. */
  function checked(
    layers: Omit<Layers, "startup" | "trust">,
  ): [string[], number] {
    const zod = spyOn(CONFIG_SCHEMA, "safeParse");
    try {
      return [warningsOf(layers), zod.mock.calls.length];
    } finally {
      zod.mockRestore();
    }
  }

  test.each([
    ["global", "global config"],
    ["inline", "inline options"],
    ["project", "project config"],
  ])("%s: zod runs up to the limit and not over it", (key, layer) => {
    // The other two layers are empty, and zod checks them as well.
    const [atLimit, calls] = checked({ [key]: layerOf(LIMIT) });
    expect(calls).toBe(3);
    expect(atLimit).toHaveLength(1);
    expect(atLimit[0]).toStartWith(`${layer}: unknown setting modle`);
    expect(checked({ [key]: layerOf(LIMIT + 1) })).toEqual([
      [`${layer}: ${TOO_LARGE}`],
      2,
    ]);
  });

  test.each([
    [{ riskPolicy: { allow: { low: Array(40_000).fill(1) } } }],
    [{ policyRules: Array(40_000).fill(1) }],
  ])(
    "many wrong entries give a bounded list and leave the config as it was",
    (layer) => {
      for (const layers of [{ project: layer }, { inline: layer }]) {
        const [lines, calls] = checked(layers);
        expect(calls).toBe(2);
        expect(lines.at(-1)).toEndWith(TOO_LARGE);
        expect(lines).toHaveLength(
          "inline" in layers && "policyRules" in layer ? 2 : 1,
        );
        const { configWarnings: _warnings, ...config } = start(layers).config;
        const plain = loadLayers({ ...layers, trust: "unknown" });
        expect(config).toEqual(plain.config);
      }
    },
  );

  test("invalid inline rules are still counted", () => {
    const inline = { ...layerOf(LIMIT + 1), policyRules: [3] };
    expect(checked({ inline })).toEqual([
      [
        "inline options: 1 policyRules entry is not valid and was ignored",
        `inline options: ${TOO_LARGE}`,
      ],
      2,
    ]);
  });

  test("a deeply nested layer is never turned into text, which would be slow", () => {
    const nested = (depth: number): Record<string, unknown> => ({
      modle: JSON.parse("[".repeat(depth) + "]".repeat(depth)),
    });
    const shallow = nested(900);
    const deep = nested(20_000);
    const text = spyOn(JSON, "stringify");
    try {
      expect(settingWarnings("project config", shallow, false)).toEqual([
        "project config: unknown setting modle has no effect",
      ]);
      expect(text.mock.calls.length).toBe(1);
      expect(settingWarnings("project config", deep, false)).toEqual([
        "project config: settings could not be checked",
      ]);
      expect(text.mock.calls.length).toBe(1);
    } finally {
      text.mockRestore();
    }
  });

  test("comments and spaces do not count", () => {
    const text = `/*${"a".repeat(LIMIT)}*/ { "foo": 1 }`;
    expect(checked({ project: text })).toEqual([
      ["project config: unknown setting foo has no effect"],
      3,
    ]);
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
    .filter(
      (block) =>
        !["plugin", "plugins", "providers"].some((key) => key in block),
    )
    .map((block): [string, Record<string, unknown>] => [file, block]),
);

/** A valid value for every setting, nested ones included. */
const VALID: Record<string, unknown> = {
  $schema: "https://example.com/config.schema.json",
  ...DEFAULT_CONFIG,
  model: "p/m",
  auditPath: "/var/log/audit.jsonl",
  policy: "Be careful.",
  escalationReviewer: {
    model: "a/b",
    variant: "high",
    outputFormat: "text",
    timeoutMs: 60_000,
  },
  systemOneProvider: {
    providerID: "p",
    modelIDs: ["m"],
    baseURL: "http://a.example.com",
    apiKeyEnv: "A_KEY",
    allowInsecureHTTP: true,
  },
  emergencyBrake: {
    ...DEFAULT_CONFIG.emergencyBrake,
    trustedHosts: ["*.example.com"],
  },
  reviewBudgetMs: 300_000,
  maxCommandChars: 12_000,
  actorProfiles: { build: "workspace" },
  policyRules: [
    {
      ...RULE,
      when: {
        actionClass: ["network"],
        actorProfile: ["operator"],
        repositoryTrust: ["untrusted"],
        ...Object.fromEntries(CONDITION_FLAG_KEYS.map((flag) => [flag, true])),
      },
    },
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

  /** Every key of `value` by its path, with list indexes left out. */
  function paths(value: unknown, path: string[] = []): string[] {
    if (Array.isArray(value)) return value.flatMap((item) => paths(item, path));
    return Object.entries(asObjectLike(value) ?? {}).flatMap(([key, child]) => [
      [...path, key].join("."),
      ...paths(child, [...path, key]),
    ]);
  }

  test("every setting at once, nested ones included", () => {
    const names = [
      ...[...SETTING_NAMES].flatMap(([parent, children]) =>
        children.map((name) => (parent === "" ? name : `${parent}.${name}`)),
      ),
      ...SYSTEM_ONE_PROVIDER_KEYS.map((name) => `systemOneProvider.${name}`),
      ...CONDITION_FLAG_KEYS.map((name) => `policyRules.when.${name}`),
    ];
    expect(paths(VALID)).toEqual(expect.arrayContaining(names));
    expectSame({ global: VALID });
    const { config, warnings } = start({ global: VALID });
    expect(warnings).toEqual([]);
    expect(config.configWarnings).toBeUndefined();
    expect(config.configDegraded).toBeUndefined();
    expect(config).toMatchObject(
      JSON.parse(JSON.stringify({ ...VALID, $schema: undefined })),
    );
  });

  test.each(Object.keys(VALID))("%s in every layer", (key) => {
    const layer = { [key]: VALID[key] };
    expectSame({ global: layer });
    expectSame({ project: layer });
    expectSame({ inline: layer });
    expectSame({ global: layer, project: layer, inline: layer });
  });
});
