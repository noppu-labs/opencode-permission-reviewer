import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import {
  DEFAULT_CONFIG,
  resolveConfig,
} from "../src/modules/config/services/config.ts";
import {
  isSystemOneReviewerModel,
  isValidEscalationReviewer,
} from "../src/modules/config/services/reviewer-model.ts";
import { noModelReason } from "../src/modules/config/services/startup-reasons.ts";
import { loadConfig } from "./config-layer-fixtures.ts";

describe("resolveConfig structured fields", () => {
  test("output keys keep their order, since the server hashes the serialized config", () => {
    const config = resolveConfig({
      escalationReviewer: { model: "openai/gpt-x" },
      reviewBudgetMs: 200_000,
      maxCommandChars: 12_000,
      auditPath: "/tmp/audit.jsonl",
      policy: "Review carefully.",
      configDegraded: ["reason"],
      // Inert with the default model, so configWarnings is present too.
      systemOneEscalation: "reasoning-first",
    });
    expect(Object.keys(config)).toEqual([
      "model",
      "variant",
      "outputFormat",
      "escalationReviewer",
      "timeoutMs",
      "reviewBudgetMs",
      "maxCommandChars",
      "maxContextChars",
      "maxPartChars",
      "maxEnrichmentChars",
      "maxIntentChars",
      "transcriptMessages",
      "intentMessages",
      "historyMessages",
      "confidenceThreshold",
      "systemOneConfidenceThreshold",
      "systemOneReasoningThreshold",
      "systemOneSupportingConfidenceThreshold",
      "systemOneScopeAlignmentThreshold",
      "systemOneIncompleteEvidenceConfidenceThreshold",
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
      "maxSessionDepth",
      "maxParentSessions",
      "actorProfiles",
      "riskPolicy",
      "repositoryTrust",
      "policyRules",
      "askDecisions",
      "emergencyBrake",
      "configDegraded",
      "configWarnings",
    ]);
  });

  test("actorProfiles keeps only known profiles, keyed by name", () => {
    const profiles = (value: unknown): unknown =>
      resolveConfig({ actorProfiles: value }).actorProfiles;
    expect(profiles({ build: "operator", plan: "admin", x: 1 })).toEqual({
      build: "operator",
    });
    expect(profiles(null)).toEqual({});
    expect(profiles("operator")).toEqual({});
    // An array is an object: its indices become names.
    expect(profiles(["reviewer"])).toEqual({ "0": "reviewer" });
  });

  test("configDegraded is kept only as a non-empty string array", () => {
    const degraded = (value: unknown): unknown =>
      resolveConfig({ configDegraded: value }).configDegraded;
    expect(degraded(["a", "b"])).toEqual(["a", "b"]);
    expect(degraded([])).toBeUndefined();
    expect(degraded(["a", 1])).toBeUndefined();
    expect(degraded("a")).toBeUndefined();
  });
});

describe("reviewer model", () => {
  test.each([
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
    "a /b",
    "a/ b",
    "\ta/b",
  ])("%j falls back to the default", (model) => {
    const config = resolveConfig({ model });
    expect(config.model).toBe(DEFAULT_CONFIG.model);
    expect(config.configDegraded).toEqual([
      "config model is invalid and was ignored",
    ]);
    expect(noModelReason(config)).toContain("config model is invalid");
  });

  test("an invalid model joins the entries the caller gives, once", () => {
    const degraded = (configDegraded: string[]): string[] | undefined =>
      resolveConfig({ model: "a/", configDegraded }).configDegraded;
    expect(degraded(["other"])).toEqual([
      "other",
      "config model is invalid and was ignored",
    ]);
    const known = ["global config model is invalid and was ignored"];
    expect(degraded(known)).toEqual(known);
    expect(resolveConfig({ model: undefined }).configDegraded).toBeUndefined();
  });

  test.each(["a/b", "openrouter/vendor/model", "a/b/"])(
    "%j is kept",
    (model) => {
      expect(resolveConfig({ model }).model).toBe(model);
    },
  );

  test('"session" is accepted', () => {
    const config = resolveConfig({ model: "session" });
    expect(config.model).toBe("session");
    expect(config.configDegraded).toBeUndefined();
  });

  test('values close to "session" are invalid and fall back to the default', () => {
    for (const model of ["Session", " session", "session ", "session/", ""]) {
      const config = resolveConfig({ model });
      expect([model, config.model]).toEqual([model, DEFAULT_CONFIG.model]);
      expect(config.configDegraded).toEqual([
        "config model is invalid and was ignored",
      ]);
    }
  });

  test('"session" takes the set variant or the model default', () => {
    expect(resolveConfig({ model: "session" }).variant).toBe("default");
    expect(resolveConfig({ model: "session", variant: "high" }).variant).toBe(
      "high",
    );
    for (const variant of ["", 5, null]) {
      expect(resolveConfig({ model: "session", variant }).variant).toBe(
        "default",
      );
    }
  });

  test("a fixed model without a variant keeps medium", () => {
    expect(resolveConfig({ model: "acme/model" }).variant).toBe("medium");
  });

  test('"session" is not a System One model, also with a generic provider', () => {
    const generic = { providerID: "omniroute", modelIDs: ["decision-1"] };
    expect(isSystemOneReviewerModel("session")).toBe(false);
    expect(isSystemOneReviewerModel("session", generic)).toBe(false);
  });

  test('"session" changes no setting other than model and variant', () => {
    const settings = {
      escalationReviewer: { model: "acme/reviewer", variant: "low" },
      outputFormat: "text",
      timeoutMs: 60_000,
      enforcementMode: "enforce",
      audit: false,
      systemOneEscalation: "reasoning-first",
    };
    const withoutModelAndVariant = (
      config: ReturnType<typeof resolveConfig>,
    ): Record<string, unknown> => {
      const { model: _model, variant: _variant, ...rest } = config;
      return rest;
    };
    expect(
      withoutModelAndVariant(resolveConfig({ ...settings, model: "session" })),
    ).toEqual(
      withoutModelAndVariant(
        resolveConfig({ ...settings, model: "acme/model" }),
      ),
    );
  });
});

describe("auditPath", () => {
  test.each([
    "logs/a.jsonl",
    "./a.jsonl",
    "../a.jsonl",
    "~foo/a",
    "  a  ",
    "~",
    "~/",
    " ~/ ",
    "~//",
    "/",
    "//",
  ])(
    "%j is relative or names no file, so it is ignored with a warning",
    (auditPath) => {
      const config = resolveConfig({ auditPath });
      expect("auditPath" in config).toBe(false);
      expect(config.configWarnings).toEqual([
        "auditPath does not name a file by an absolute path or one under ~/; using the default path",
      ]);
      expect(config.configDegraded).toBeUndefined();
    },
  );

  test.each([
    "~/a",
    "/var/log/a.jsonl",
    "/x/audit.jsonl/",
    "~/x/audit.jsonl/",
    tmpdir(),
  ])("%j is kept", (auditPath) => {
    const config = resolveConfig({ auditPath });
    expect(config.auditPath).toBe(auditPath);
    expect(config.configWarnings).toBeUndefined();
  });

  test.each(["", "   ", 5, null])(
    "%j counts as absent, without a warning",
    (auditPath) => {
      const config = resolveConfig({ auditPath });
      expect("auditPath" in config).toBe(false);
      expect(config.configWarnings).toBeUndefined();
    },
  );
});

describe("escalation reviewer", () => {
  const reviewer = (value: unknown): unknown =>
    resolveConfig({ escalationReviewer: value }).escalationReviewer;

  test("resolution fills defaults and rejects non-reasoning reviewers", () => {
    expect(
      reviewer({ model: "a/b", variant: "", outputFormat: "TEXT" }),
    ).toEqual({
      model: "a/b",
      variant: "medium",
      outputFormat: "json_schema",
      timeoutMs: DEFAULT_CONFIG.timeoutMs,
    });
    expect(
      reviewer({
        model: "a/b",
        variant: "low",
        outputFormat: "text",
        timeoutMs: 1,
      }),
    ).toEqual({
      model: "a/b",
      variant: "low",
      outputFormat: "text",
      timeoutMs: 5_000,
    });
    const rejected = [
      { model: "no-slash" },
      { model: "a/" },
      { model: "/b" },
      { model: "a//b" },
      { model: "a/ " },
      { model: "a/b " },
      { model: "opencode/jev" },
      { model: 5 },
      Object.assign(["x"], { model: "a/b" }),
      null,
      "a/b",
    ];
    expect(rejected.map(reviewer)).toEqual(rejected.map(() => undefined));
  });

  test.each([
    [{ model: "a/b" }, true],
    [
      { model: "a/b", variant: "low", outputFormat: "text", timeoutMs: 9 },
      true,
    ],
    [{ model: "a/b", outputFormat: "json_schema" }, true],
    [{ model: "no-slash" }, false],
    [{ model: "a/" }, false],
    [{ model: "/b" }, false],
    [{ model: "a//b" }, false],
    [{ model: "a/ " }, false],
    [{ model: " /b" }, false],
    [{ model: "a/ /b" }, false],
    [{ model: " a/b" }, false],
    [{ model: "a/b " }, false],
    [{ model: "openrouter/vendor/model" }, true],
    [{ model: "opencode/jev-2" }, false],
    [{ model: "a/b", variant: "" }, false],
    [{ model: "a/b", variant: 5 }, false],
    [{ model: "a/b", outputFormat: "TEXT" }, false],
    [{ model: "a/b", timeoutMs: 1.5 }, false],
    [{ model: "a/b", timeoutMs: "9" }, false],
    [Object.assign(["x"], { model: "a/b" }), false],
    [null, false],
  ])("isValidEscalationReviewer(%j) is %p", (value, valid) => {
    expect(isValidEscalationReviewer(value)).toBe(valid);
  });

  test("a model id splitModel rejects is never a System One model", () => {
    expect(
      ["no-slash", "/jev", "opencode/"].map((model) =>
        isSystemOneReviewerModel(model),
      ),
    ).toEqual([false, false, false]);
    expect(isSystemOneReviewerModel("typesafe-ai/jev")).toBe(true);
  });

  test('escalationReviewer.model "session" is invalid and reported', () => {
    expect(isValidEscalationReviewer({ model: "session" })).toBe(false);
    expect(
      resolveConfig({ escalationReviewer: { model: "session" } })
        .escalationReviewer,
    ).toBeUndefined();
    expect(
      loadConfig({ global: { escalationReviewer: { model: "session" } } })
        .configDegraded,
    ).toEqual(["global config escalationReviewer is invalid and was ignored"]);
  });

  test('a valid escalationReviewer without a variant has medium with "session"', () => {
    expect(
      resolveConfig({
        model: "session",
        escalationReviewer: { model: "acme/reviewer" },
      }).escalationReviewer?.variant,
    ).toBe("medium");
  });

  test("an escalationReviewer without a variant has medium when no model is set", () => {
    expect(
      resolveConfig({ escalationReviewer: { model: "acme/reviewer" } })
        .escalationReviewer?.variant,
    ).toBe("medium");
  });
});
