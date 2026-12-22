import { describe, expect, test } from "bun:test";
import { evaluatePolicy } from "../src/modules/policy/policy-engine.ts";
import { type Loaded, loadLayers } from "./config-layer-fixtures.ts";
import { capability, someone } from "./policy-fixtures.ts";

const EFFECTS = ["allow", "review", "manual", "deny"] as const;
const MISSPELLED = { wen: { deletion: true } };
const GLOBAL_ENTRY =
  "1 policy rule(s) from the global config were dropped by validation";
const GLOBAL_WARNING =
  "permission-reviewer: 1 policy rule(s) in the global config are invalid and were dropped; automatic approval stays disabled until they are fixed";
const INLINE_ENTRY =
  "1 policy rule(s) from inline config were dropped by validation";

function rule(source: string, effect = "deny", id = "r"): object {
  return { id, source, effect, reason: "why" };
}

function projectDropped(count: number): string {
  return `permission-reviewer: ${count} policy rule(s) in the project config are invalid and were dropped`;
}

function projectUnknownKey(count: number): string {
  return `permission-reviewer: ${count} policy rule(s) in the project config have a key that is not recognised; each applies as if the key were not there`;
}

/** The route for a request that deletes nothing. */
function route({ config }: Loaded): string {
  return evaluatePolicy(capability(), someone, config, config.policyRules)
    .finalRoute;
}

describe.each([...EFFECTS])("a %s rule with a misspelled when", (effect) => {
  test("is dropped from the global config, which degrades", () => {
    const good = rule("global", "manual", "good");
    const policyRules = [{ ...rule("global", effect), ...MISSPELLED }, good];
    const { config, warnings } = loadLayers({ global: { policyRules } });
    expect(config.policyRules).toEqual([good] as typeof config.policyRules);
    expect(config.configDegraded).toEqual([GLOBAL_ENTRY]);
    expect(warnings).toEqual([GLOBAL_WARNING]);
  });

  test("is dropped from trusted inline options, which degrade", () => {
    const good = rule("inline", "manual", "good");
    const policyRules = [{ ...rule("inline", effect), ...MISSPELLED }, good];
    const { config, warnings } = loadLayers({ inline: { policyRules } });
    expect(config.policyRules).toEqual([good] as typeof config.policyRules);
    expect(config.configDegraded).toEqual([INLINE_ENTRY]);
    expect(warnings).toEqual([]);
  });

  test.each(["unknown", "project"] as const)(
    "still applies from %s inline options",
    (trust) => {
      const policyRules = [{ ...rule("inline", effect), ...MISSPELLED }];
      const loaded = loadLayers({ inline: { policyRules }, trust });
      expect(loaded.config.policyRules).toEqual([
        rule("project", effect),
      ] as typeof loaded.config.policyRules);
      expect(loaded.config.configDegraded).toBeUndefined();
      expect(loaded.warnings).toEqual([]);
      expect(route(loaded)).toBe(effect === "allow" ? "review" : effect);
    },
  );

  test("still applies from the project config, with a warning", () => {
    const policyRules = [{ ...rule("project", effect), ...MISSPELLED }];
    const loaded = loadLayers({ project: { policyRules } });
    expect(loaded.config.policyRules).toEqual([
      rule("project", effect),
    ] as typeof loaded.config.policyRules);
    expect(loaded.config.configDegraded).toBeUndefined();
    expect(loaded.config.configWarnings).toBeUndefined();
    expect(loaded.warnings).toEqual([projectUnknownKey(1)]);
    expect(route(loaded)).toBe(effect === "allow" ? "review" : effect);
  });
});

describe("other unrecognised rule keys", () => {
  test.each([
    ["description", '"description": "text"'],
    ["enabled", '"enabled": false'],
    ["__proto__", '"__proto__": {"when": {"deletion": true}}'],
  ])("%s is handled per layer", (_key, member) => {
    const text = (source: string): string =>
      `{"policyRules": [{"id": "r", "source": "${source}", "effect": "deny", "reason": "why", ${member}}]}`;
    const global = loadLayers({ global: text("global") });
    expect(global.config.policyRules).toEqual([]);
    expect(global.config.configDegraded).toEqual([GLOBAL_ENTRY]);
    const inline = loadLayers({ inline: JSON.parse(text("inline")) });
    expect(inline.config.policyRules).toEqual([]);
    expect(inline.config.configDegraded).toEqual([INLINE_ENTRY]);
    const project = loadLayers({ project: text("project") });
    expect(route(project)).toBe("deny");
    expect(project.config.configDegraded).toBeUndefined();
    expect(project.warnings).toEqual([projectUnknownKey(1)]);
  });

  test("an undefined inline value is not an unrecognised key", () => {
    const policyRules = [{ ...rule("inline"), wen: undefined }];
    const { config } = loadLayers({ inline: { policyRules } });
    expect(config.policyRules).toHaveLength(1);
    expect(config.configDegraded).toBeUndefined();
  });

  test("a global allow with a misspelled when no longer matches a request", () => {
    const load = (extra: object): Loaded =>
      loadLayers({
        global: { policyRules: [{ ...rule("global", "allow"), ...extra }] },
      });
    expect(route(load({}))).toBe("allow");
    expect(route(load(MISSPELLED))).toBe("review");
  });

  test("a global rule that calls itself project is kept, and its layer degrades", () => {
    const policyRules = [{ ...rule("project"), ...MISSPELLED }];
    const loaded = loadLayers({ global: { policyRules } });
    expect(route(loaded)).toBe("deny");
    expect(loaded.config.configDegraded).toEqual([GLOBAL_ENTRY]);
  });
});

describe("project rules are counted with the source the merge gives them", () => {
  test.each([
    ["no source", undefined],
    ["a source outside the closed set", "remote"],
  ])("%s: applied, and not reported as dropped", (_label, source) => {
    const policyRules = [{ ...rule("project"), source }];
    const loaded = loadLayers({ project: { policyRules } });
    expect(route(loaded)).toBe("deny");
    expect(loaded.warnings).toEqual([]);
  });

  test("a global or trusted inline rule without a source stays invalid", () => {
    const policyRules = [{ ...rule("global"), source: undefined }];
    const global = loadLayers({ global: { policyRules } });
    expect(global.config.policyRules).toEqual([]);
    expect(global.config.configDegraded).toEqual([GLOBAL_ENTRY]);
    const inline = loadLayers({ inline: { policyRules } });
    expect(inline.config.policyRules).toEqual([]);
    expect(inline.config.configDegraded).toEqual([INLINE_ENTRY]);
  });

  test("each dropped rule is counted once, apart from the unrecognised keys", () => {
    const { config, warnings } = loadLayers({
      project: {
        policyRules: [
          { ...rule("project", "block"), ...MISSPELLED },
          { ...rule("project"), reason: undefined },
          { ...rule("project"), when: { delete: true } },
          null,
          "text",
          { ...rule("project"), ...MISSPELLED },
          { ...rule("project"), description: "text" },
          rule("project"),
        ],
      },
    });
    expect(config.policyRules).toHaveLength(3);
    expect(warnings).toEqual([projectDropped(5), projectUnknownKey(2)]);
  });

  test.each([[{}], [null], ["text"]])(
    "a policyRules of %j counts as one dropped rule",
    (policyRules) => {
      const { warnings } = loadLayers({ project: { policyRules } });
      expect(warnings).toEqual([projectDropped(1)]);
    },
  );
});
