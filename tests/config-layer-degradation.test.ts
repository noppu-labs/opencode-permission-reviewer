import { describe, expect, test } from "bun:test";
import { systemOneProviderIssue } from "../src/modules/config/models/system-one-provider-config.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import { loadConfig, loadLayers } from "./config-layer-fixtures.ts";

const BAD_RULE = { id: "", source: "global", effect: "deny", reason: "x" };
const INVALID: Record<string, unknown> = {
  escalationReviewer: { model: "no-slash" },
  policyRules: [BAD_RULE, BAD_RULE],
  enforcementMode: "ENFORCE",
  escalationMode: "DENY",
};
const UNTIL_FIXED =
  "automatic approval stays disabled until it is fixed; restart OpenCode if approval stays off after the fix";

describe("trusted layers that cannot be honored degrade the config", () => {
  test("every invalid global and inline field is recorded, in a fixed order", () => {
    const { config, warnings } = loadLayers({
      global: INVALID,
      inline: { ...INVALID, policyRules: [BAD_RULE] },
    });
    expect(config.configDegraded).toEqual([
      "global config escalationReviewer is invalid and was ignored",
      "2 policy rule(s) from the global config were dropped by validation",
      "global config enforcementMode is invalid and was ignored",
      "global config escalationMode is invalid and was ignored",
      "1 policy rule(s) from inline config were dropped by validation",
      "inline config escalationReviewer is invalid and was ignored",
      "inline config enforcementMode is invalid and was ignored",
      "inline config escalationMode is invalid and was ignored",
    ]);
    // Only the global file is warned about; inline input is recorded only.
    expect(warnings).toEqual([
      `permission-reviewer: global config escalationReviewer is invalid and was ignored; ${UNTIL_FIXED}`,
      "permission-reviewer: 2 policy rule(s) in the global config are invalid and were dropped; automatic approval stays disabled until they are fixed; restart OpenCode if approval stays off after the fix",
      `permission-reviewer: global config enforcementMode is invalid and was ignored; ${UNTIL_FIXED}`,
      `permission-reviewer: global config escalationMode is invalid and was ignored; ${UNTIL_FIXED}`,
    ]);
  });

  test("an OpenCode Go decision model as escalationReviewer is dropped and degrades the config", () => {
    const { config } = loadLayers({
      global: {
        model: "opencode-go/jev-1.16",
        escalationReviewer: { model: "opencode-go/gemini-decision-1" },
      },
    });
    expect(config.escalationReviewer).toBeUndefined();
    expect(config.configDegraded).toEqual([
      "global config escalationReviewer is invalid and was ignored",
    ]);
  });

  test.each([
    [
      "global",
      { global: { enforcementMode: "observe", escalationMode: "manual" } },
    ],
    [
      "global",
      { global: { enforcementMode: "enforce", escalationMode: "deny" } },
    ],
    [
      "inline",
      { inline: { enforcementMode: "observe", escalationMode: "manual" } },
    ],
    [
      "inline",
      { inline: { enforcementMode: "enforce", escalationMode: "deny" } },
    ],
  ])("valid %s modes do not degrade", (_layer, layers) => {
    const { config, warnings } = loadLayers(layers);
    expect(config.configDegraded).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  test.each(["unknown", "project"] as const)(
    "%s inline options never degrade the config",
    (trust) => {
      const { config, warnings } = loadLayers({ inline: INVALID, trust });
      expect(config.configDegraded).toBeUndefined();
      expect(warnings).toEqual([]);
    },
  );

  test("only trusted inline options carry their own configDegraded", () => {
    const degraded = (trust: "trusted" | "unknown"): unknown =>
      loadLayers({ inline: { configDegraded: ["inline reason"] }, trust })
        .config.configDegraded;
    expect(degraded("trusted")).toEqual(["inline reason"]);
    expect(degraded("unknown")).toBeUndefined();
    // Degradation the loader finds replaces the inline value.
    expect(
      loadLayers({ inline: { configDegraded: ["x"], escalationMode: "?" } })
        .config.configDegraded,
    ).toEqual(["inline config escalationMode is invalid and was ignored"]);
  });

  test("an invalid project layer warns about dropped rules but never degrades", () => {
    const { config, warnings } = loadLayers({ project: INVALID });
    expect(config.configDegraded).toBeUndefined();
    expect(warnings).toEqual([
      "permission-reviewer: 2 policy rule(s) in the project config are invalid and were dropped",
    ]);
  });

  test("layer warnings come first, global before project", () => {
    const { config, warnings } = loadLayers({
      global: "{bad",
      project: "{bad",
    });
    expect(config.configDegraded).toEqual([
      "global config file is malformed and was ignored",
    ]);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain("global.jsonc is malformed and was ignored");
    expect(warnings[1]).toContain(
      "permission-reviewer.jsonc is malformed and was ignored",
    );
    expect(warnings[2]).toBe(
      `permission-reviewer: global config file is malformed and was ignored; requests are not reviewed and ${UNTIL_FIXED}`,
    );
  });
});

describe("an invalid model degrades the config", () => {
  const INVALID_MODELS = [
    "a/",
    "/b",
    "/",
    "a//b",
    "nope",
    "",
    5,
    null,
    "a/ ",
    " /b",
    " / ",
    "a/ /b",
    " a/b",
    "a/b ",
  ];

  test.each(INVALID_MODELS)(
    "global %j is recorded and warned about, and the default is used",
    (model) => {
      const { config, warnings } = loadLayers({ global: { model } });
      const entry = "global config model is invalid and was ignored";
      expect(config.model).toBe(DEFAULT_CONFIG.model);
      expect(config.configDegraded).toEqual([entry]);
      expect(warnings).toEqual([
        `permission-reviewer: ${entry}; requests are not reviewed and ${UNTIL_FIXED}`,
      ]);
    },
  );

  test.each(INVALID_MODELS)(
    "trusted inline %j is recorded without a warning, and the default is used",
    (model) => {
      const { config, warnings } = loadLayers({ inline: { model } });
      expect(config.model).toBe(DEFAULT_CONFIG.model);
      expect(config.configDegraded).toEqual([
        "inline config model is invalid and was ignored",
      ]);
      expect(warnings).toEqual([]);
    },
  );

  test("a valid or absent model adds nothing", () => {
    const model = "openrouter/vendor/model";
    for (const layers of [{ global: { model } }, { inline: { model } }]) {
      const { config, warnings } = loadLayers(layers);
      expect(config.model).toBe(model);
      expect(config.configDegraded).toBeUndefined();
      expect(warnings).toEqual([]);
    }
    expect(loadConfig({ global: {}, inline: {} }).configDegraded).toBe(
      undefined,
    );
  });

  test("an untrusted layer cannot set the model, so it never degrades", () => {
    for (const layers of [
      { project: { model: "nope" } },
      { inline: { model: "nope" }, trust: "unknown" as const },
      { inline: { model: "nope" }, trust: "project" as const },
    ]) {
      const { config, warnings } = loadLayers(layers);
      expect(config.model).toBe(DEFAULT_CONFIG.model);
      expect(config.configDegraded).toBeUndefined();
      expect(warnings).toEqual([]);
    }
  });

  test("the model comes before the escalation reviewer", () => {
    const raw = { model: "nope", escalationReviewer: { model: "a/" } };
    expect(loadConfig({ global: raw, inline: raw }).configDegraded).toEqual([
      "global config model is invalid and was ignored",
      "global config escalationReviewer is invalid and was ignored",
      "inline config model is invalid and was ignored",
      "inline config escalationReviewer is invalid and was ignored",
    ]);
  });
});

describe("an invalid systemOneProvider degrades the config", () => {
  const INSECURE = { providerID: "a", baseURL: "http://10.0.0.5" };
  const issue = (value: unknown): string => {
    const found = systemOneProviderIssue(value);
    if (found === undefined) throw new Error("expected an issue");
    return found;
  };

  test("a global value that fails validation is recorded and warned about", () => {
    const { config, warnings } = loadLayers({
      global: { systemOneProvider: INSECURE },
    });
    const entry = `global config systemOneProvider is invalid and was ignored: ${issue(INSECURE)}`;
    expect(config.configDegraded).toEqual([entry]);
    expect(config.systemOneProvider).toBeUndefined();
    expect(warnings).toEqual([`permission-reviewer: ${entry}; ${UNTIL_FIXED}`]);
  });

  test("a null global value is recorded as not an object", () => {
    const { config } = loadLayers({ global: { systemOneProvider: null } });
    expect(config.configDegraded).toEqual([
      "global config systemOneProvider is invalid and was ignored: systemOneProvider must be an object",
    ]);
    expect(config.systemOneProvider).toBeUndefined();
  });

  test("a trusted inline value that fails validation is recorded without a warning", () => {
    const { config, warnings } = loadLayers({
      inline: { systemOneProvider: INSECURE },
    });
    expect(config.configDegraded).toEqual([
      `inline config systemOneProvider is invalid and was ignored: ${issue(INSECURE)}`,
    ]);
    expect(config.systemOneProvider).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  test.each(["unknown", "project"] as const)(
    "%s inline options never degrade the config",
    (trust) => {
      const { config, warnings } = loadLayers({
        inline: { systemOneProvider: INSECURE },
        trust,
      });
      expect(config.configDegraded).toBeUndefined();
      expect(warnings).toEqual([]);
    },
  );

  test("a valid or absent value adds nothing", () => {
    for (const global of [
      { systemOneProvider: { providerID: "a", modelIDs: ["m"] } },
      {},
    ]) {
      const { config, warnings } = loadLayers({ global });
      expect(config.configDegraded).toBeUndefined();
      expect(warnings.filter((w) => w.includes(UNTIL_FIXED))).toEqual([]);
    }
  });

  test("an escalation reviewer is judged against the provider's modelIDs", () => {
    const escalationReviewer = { model: "omniroute/b" };
    const withoutIDs = loadConfig({
      global: {
        systemOneProvider: { providerID: "omniroute" },
        escalationReviewer,
      },
    });
    expect(withoutIDs.configDegraded).toEqual([
      'global config escalationReviewer is a System One model on systemOneProvider "omniroute" and was ignored',
    ]);
    expect(withoutIDs.escalationReviewer).toBeUndefined();
    const withIDs = loadConfig({
      global: {
        systemOneProvider: { providerID: "omniroute", modelIDs: ["a"] },
        escalationReviewer,
      },
    });
    expect(withIDs.configDegraded).toBeUndefined();
    expect(withIDs.escalationReviewer).toMatchObject(escalationReviewer);
  });
});

describe("a message about an invalid setting does not repeat its value", () => {
  const VALUE = "PASTED-BY-MISTAKE";
  const SETTINGS: Record<string, unknown> = {
    model: VALUE,
    escalationReviewer: { model: VALUE },
    systemOneProvider: VALUE,
    enforcementMode: VALUE,
    escalationMode: VALUE,
    sessionSteeringStrictness: VALUE,
    otherPluginAskStrictness: VALUE,
    systemOneEscalation: VALUE,
    reasoningReviewerAllowStrictness: VALUE,
    systemOneDenialReview: VALUE,
    auditPath: VALUE,
    emergencyBrake: { trustedHosts: [VALUE] },
    policyRules: [{ id: VALUE, reason: VALUE }],
  };

  test.each([{ global: SETTINGS }, { inline: SETTINGS }])("%#", (layers) => {
    const { config, warnings } = loadLayers(layers);
    expect(config.configWarnings).toHaveLength(7);
    expect(config.configDegraded).toHaveLength(6);
    expect(
      [
        ...warnings,
        ...(config.configWarnings ?? []),
        ...(config.configDegraded ?? []),
      ].filter((text) => text.includes(VALUE)),
    ).toEqual([]);
  });

  // The provider's check stops at its first problem.
  test.each([
    { providerID: `${VALUE}/` },
    { modelIDs: `${VALUE}` },
    { modelIDs: [`${VALUE} `, 1] },
    { baseURL: VALUE },
    { baseURL: `ftp://${VALUE}.test` },
    { baseURL: `https://user:${VALUE}@acme.test` },
    { apiKeyEnv: VALUE },
    { allowInsecureHTTP: VALUE },
  ])("systemOneProvider %j", (field) => {
    const systemOneProvider = {
      providerID: "acme",
      modelIDs: ["m"],
      baseURL: "https://acme.test",
      ...field,
    };
    const { config, warnings } = loadLayers({ global: { systemOneProvider } });
    const [name = ""] = Object.keys(field);
    const [reason = ""] = config.configDegraded ?? [];
    expect(reason).toContain(`systemOneProvider.${name}`);
    expect([reason, ...warnings].join("\n")).not.toContain(VALUE);
  });

  test("the syntax error of a malformed file is named without the file's text", () => {
    const { warnings } = loadLayers({
      global: `{"model": ${VALUE.replaceAll("-", "_")}}`,
      project: "[]",
    });
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toEndWith(
      "global.jsonc is malformed and was ignored (JSON Parse error: Unexpected identifier …)",
    );
    expect(warnings[1]).toEndWith("(top-level value is not a JSON object)");
    expect(warnings[2]).toBe(
      `permission-reviewer: global config file is malformed and was ignored; requests are not reviewed and ${UNTIL_FIXED}`,
    );
  });
});

describe("config warnings reach stderr without degrading", () => {
  const INVALID_ESCALATION =
    'systemOneEscalation is not "standard" or "reasoning-first"; using "standard"';
  const INVALID_DENIAL = "systemOneDenialReview is not a boolean; using false";
  const NOT_JEV =
    'systemOneEscalation "reasoning-first" is inactive: the reviewer model is not a System One model';

  test("an invalid global routing value falls back and warns", () => {
    const { config, warnings } = loadLayers({
      global: { systemOneEscalation: "on", systemOneDenialReview: "yes" },
    });
    expect(config.systemOneEscalation).toBe("standard");
    expect(config.systemOneDenialReview).toBe(false);
    expect(config.configDegraded).toBeUndefined();
    expect(config.configWarnings).toEqual([INVALID_ESCALATION, INVALID_DENIAL]);
    expect(warnings).toEqual([
      `permission-reviewer: ${INVALID_ESCALATION}`,
      `permission-reviewer: ${INVALID_DENIAL}`,
    ]);
  });

  test("a relative auditPath is ignored and warned about, from either trusted layer", () => {
    const warning =
      "auditPath does not name a file by an absolute path or one under ~/; using the default path";
    const raw = { auditPath: "logs/a.jsonl" };
    for (const layers of [{ global: raw }, { inline: raw }]) {
      const { config, warnings } = loadLayers(layers);
      expect(config.auditPath).toBeUndefined();
      expect(config.configDegraded).toBeUndefined();
      expect(config.configWarnings).toEqual([warning]);
      expect(warnings).toEqual([`permission-reviewer: ${warning}`]);
    }
  });

  const INERT = {
    systemOneEscalation: "reasoning-first",
    systemOneDenialReview: true,
    reviewBudgetMs: 5000,
    systemOneProvider: { providerID: "gateway" },
  };

  test.each(["global", "inline"])(
    "an invalid %s model is recorded once and gives no warning about the default model",
    (layer) => {
      const { config, warnings } = loadLayers({
        [layer]: { ...INERT, model: "a/" },
      });
      const valid = loadLayers({ [layer]: { ...INERT, model: "a/b" } }).config;
      expect(config.configDegraded).toEqual([
        `${layer} config model is invalid and was ignored`,
      ]);
      const own = (valid.configWarnings ?? []).filter(
        (warning) => !warning.includes("inactive"),
      );
      expect(own.length).toBeGreaterThan(0);
      expect(valid.configWarnings?.length).toBe(own.length + 3);
      expect(config.configWarnings).toEqual(own);
      expect(
        warnings.filter((line) => line.includes("model is invalid")),
      ).toHaveLength(layer === "global" ? 1 : 0);
    },
  );

  test("an inert global setting warns", () => {
    const { config, warnings } = loadLayers({
      global: { systemOneEscalation: "reasoning-first" },
    });
    expect(config.systemOneEscalation).toBe("reasoning-first");
    expect(config.configWarnings).toEqual([NOT_JEV]);
    expect(warnings).toEqual([`permission-reviewer: ${NOT_JEV}`]);
  });

  test("printConfigWarnings false keeps the warnings on the config and off stderr", () => {
    const { config, warnings } = loadLayers({
      global: { systemOneEscalation: "reasoning-first" },
      printConfigWarnings: false,
    });
    expect(config.configWarnings).toEqual([NOT_JEV]);
    expect(warnings).toEqual([]);
  });

  test("printConfigWarnings false still reports a malformed global file", () => {
    const { warnings } = loadLayers({
      global: "{not json",
      printConfigWarnings: false,
    });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("is malformed and was ignored");
  });

  test("trusted inline values warn like the global file", () => {
    const { config, warnings } = loadLayers({
      inline: { systemOneDenialReview: "yes" },
    });
    expect(config.configWarnings).toEqual([INVALID_DENIAL]);
    expect(warnings).toEqual([`permission-reviewer: ${INVALID_DENIAL}`]);
  });

  test.each(["unknown", "project"] as const)(
    "%s inline options cannot set either key, so they never warn",
    (trust) => {
      const { config, warnings } = loadLayers({
        inline: {
          systemOneEscalation: "reasoning-first",
          systemOneDenialReview: "yes",
        },
        trust,
      });
      expect(config.systemOneEscalation).toBe("standard");
      expect(config.systemOneDenialReview).toBe(false);
      expect(config.configWarnings).toBeUndefined();
      expect(warnings).toEqual([]);
    },
  );

  test("degradation warnings come before config warnings", () => {
    const { config, warnings } = loadLayers({
      global: { escalationMode: "DENY", systemOneEscalation: "on" },
    });
    expect(config.configDegraded).toEqual([
      "global config escalationMode is invalid and was ignored",
    ]);
    expect(warnings).toEqual([
      `permission-reviewer: global config escalationMode is invalid and was ignored; ${UNTIL_FIXED}`,
      `permission-reviewer: ${INVALID_ESCALATION}`,
    ]);
  });
});
