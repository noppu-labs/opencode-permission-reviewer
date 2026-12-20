import { expect, test } from "bun:test";
import {
  type KeySpec,
  PANEL_KEYS,
  type PanelEdit,
  type PanelKey,
} from "../src/modules/config/models/panel-keys.ts";
import { resolveConfig } from "../src/modules/config/services/config.ts";
import { looseningOf } from "../src/modules/config/services/panel-loosening.ts";
import {
  decodePanelSettings,
  panelSettingsOf,
  resolvePanelSettings,
  samePanelValue,
  validatePanelEdit,
  valueProblem,
} from "../src/modules/config/services/panel-settings.ts";

const KEYS = Object.keys(PANEL_KEYS) as PanelKey[];

/** An edit as it could arrive from outside the type system. */
const unchecked = (edit: object): PanelEdit => edit as PanelEdit;

test("enforcementMode accepts observe and enforce only", () => {
  expect(
    validatePanelEdit({
      kind: "set",
      key: "enforcementMode",
      value: "enforce",
    }),
  ).toBeUndefined();
  expect(
    validatePanelEdit({
      kind: "set",
      key: "enforcementMode",
      value: "observe",
    }),
  ).toBeUndefined();
  const refused = validatePanelEdit(
    unchecked({ kind: "set", key: "enforcementMode", value: "strict" }),
  );
  expect(refused).toContain("observe");
  expect(refused).toContain("enforce");
  expect(
    validatePanelEdit(
      unchecked({ kind: "set", key: "enforcementMode", value: true }),
    ),
  ).toBeDefined();
});

test("a key that is not optional cannot be unset", () => {
  expect(
    validatePanelEdit({ kind: "unset", key: "enforcementMode" }),
  ).toContain("cannot be unset");
});

test("enforce to observe loosens, observe to enforce does not", () => {
  const edit = (value: "observe" | "enforce"): PanelEdit => ({
    kind: "set",
    key: "enforcementMode",
    value,
  });
  expect(
    looseningOf(edit("observe"), { enforcementMode: "enforce" }),
  ).toContain("never enforces policy rules or actor gates");
  expect(
    looseningOf(edit("enforce"), { enforcementMode: "observe" }),
  ).toBeUndefined();
  expect(
    looseningOf(
      { kind: "unset", key: "enforcementMode" },
      {
        enforcementMode: "enforce",
      },
    ),
  ).toBeUndefined();
});

test("deny to manual loosens", () => {
  const edit = { kind: "set", key: "escalationMode", value: "manual" } as const;
  expect(looseningOf(edit, { escalationMode: "deny" })).toContain(
    "can stall on a prompt",
  );
  expect(
    looseningOf(
      { kind: "set", key: "escalationMode", value: "deny" },
      { escalationMode: "manual" },
    ),
  ).toBeUndefined();
});

test("looseningOf compares against the file value, not the running value", () => {
  // The file says observe: picking enforce tightens it, whatever the server runs.
  expect(
    looseningOf(
      { kind: "set", key: "enforcementMode", value: "enforce" },
      { enforcementMode: "observe" },
    ),
  ).toBeUndefined();
  // The file says enforce: picking observe loosens it.
  expect(
    looseningOf(
      { kind: "set", key: "enforcementMode", value: "observe" },
      { enforcementMode: "enforce" },
    ),
  ).toBeDefined();
});

function endpoints(spec: KeySpec): unknown[] {
  switch (spec.kind) {
    case "enum":
      return [...spec.options];
    case "bool":
      return [true, false];
    case "int":
    case "number":
      return [spec.min, spec.max];
    case "text":
      return ["value"];
  }
}

test("an unknown key is refused, not thrown on", () => {
  for (const key of ["policyRules", "actorProfiles", "__proto__", "toString"]) {
    expect(
      validatePanelEdit(unchecked({ kind: "set", key, value: "x" })),
    ).toContain("not a setting");
    expect(validatePanelEdit(unchecked({ kind: "unset", key }))).toContain(
      "not a setting",
    );
  }
});

test("the table never reaches the policy rules, actor profiles or risk policy", () => {
  for (const key of KEYS) {
    const [first] = PANEL_KEYS[key].path;
    expect(["policyRules", "actorProfiles", "riskPolicy"]).not.toContain(first);
  }
  for (const name of ["policyRules", "actorProfiles", "riskPolicy"]) {
    expect(KEYS as string[]).not.toContain(name);
  }
});

test("each enum key's options are exactly the values the loader honours", () => {
  for (const key of KEYS) {
    const spec: KeySpec = PANEL_KEYS[key];
    if (spec.kind !== "enum") continue;
    const candidates = [...spec.options, "strict", "", "Enforce", " observe"];
    for (const candidate of candidates) {
      const raw = spec.path.reduceRight<Record<string, unknown>>(
        (inner, step) => ({ [step]: inner }),
        candidate as never,
      );
      expect(resolvePanelSettings(raw)[key] === candidate).toBe(
        spec.options.includes(candidate),
      );
    }
  }
});

test("every table key round-trips through the loader", () => {
  for (const key of KEYS) {
    const spec: KeySpec = PANEL_KEYS[key];
    for (const value of endpoints(spec)) {
      expect(
        validatePanelEdit({ kind: "set", key, value } as never),
      ).toBeUndefined();
      const raw = spec.path.reduceRight<Record<string, unknown>>(
        (inner, step) => ({ [step]: inner }),
        value as never,
      );
      expect(resolvePanelSettings(raw)[key]).toBe(value as never);
    }
  }
});

test("panelSettingsOf fills the loader defaults", () => {
  expect(panelSettingsOf(resolveConfig({}))).toEqual({
    enforcementMode: "observe",
    escalationMode: "manual",
  });
  expect(resolvePanelSettings({ enforcementMode: "enforce" })).toEqual({
    enforcementMode: "enforce",
    escalationMode: "manual",
  });
});

test("decodePanelSettings returns undefined for non-objects, wrong-typed fields and unknown values", () => {
  expect(decodePanelSettings(undefined)).toBeUndefined();
  expect(decodePanelSettings("x")).toBeUndefined();
  expect(decodePanelSettings([])).toBeUndefined();
  // A missing key is not "not set": a partial object is not decoded at all.
  expect(decodePanelSettings({})).toBeUndefined();
  expect(decodePanelSettings({ enforcementMode: "enforce" })).toBeUndefined();
  expect(decodePanelSettings({ enforcementMode: "strict" })).toBeUndefined();
  expect(decodePanelSettings({ enforcementMode: 1 })).toBeUndefined();
  expect(
    decodePanelSettings({ enforcementMode: "enforce", escalationMode: "x" }),
  ).toBeUndefined();
  expect(
    decodePanelSettings({
      enforcementMode: "enforce",
      escalationMode: "deny",
      extra: 1,
    }),
  ).toEqual({ enforcementMode: "enforce", escalationMode: "deny" });
});

test("samePanelValue compares one key", () => {
  expect(
    samePanelValue(
      { enforcementMode: "enforce", escalationMode: "deny" },
      { enforcementMode: "enforce", escalationMode: "manual" },
      "enforcementMode",
    ),
  ).toBe(true);
  expect(
    samePanelValue(
      { enforcementMode: "enforce" },
      { enforcementMode: "observe" },
      "enforcementMode",
    ),
  ).toBe(false);
});

const INT: KeySpec = {
  kind: "int",
  path: ["n"],
  reload: "restart",
  min: 5000,
  max: 600000,
};
const NUM: KeySpec = {
  kind: "number",
  path: ["n"],
  reload: "restart",
  min: 0.5,
  max: 1,
};

test("numeric kinds refuse non-numbers, NaN, fractions of an integer key and out-of-range values", () => {
  for (const bad of [
    "60s",
    "6e4",
    Number.NaN,
    60000.5,
    1000,
    600001,
    "",
    null,
  ]) {
    expect(valueProblem("timeoutMs", INT, bad)).toContain("5000 to 600000");
  }
  expect(valueProblem("timeoutMs", INT, 5000)).toBeUndefined();
  for (const bad of [
    "0.5abc",
    Number.NaN,
    Number.POSITIVE_INFINITY,
    0.2,
    1.1,
    -1,
  ]) {
    expect(valueProblem("confidenceThreshold", NUM, bad)).toContain("0.5 to 1");
  }
  expect(valueProblem("confidenceThreshold", NUM, 0.75)).toBeUndefined();
});

test("bool and text kinds", () => {
  const bool: KeySpec = { kind: "bool", path: ["b"], reload: "restart" };
  const text: KeySpec = { kind: "text", path: ["t"], reload: "restart" };
  expect(valueProblem("debug", bool, "true")).toBeDefined();
  expect(valueProblem("debug", bool, false)).toBeUndefined();
  expect(valueProblem("auditPath", text, "  ")).toBeDefined();
  expect(valueProblem("auditPath", text, 3)).toBeDefined();
  expect(valueProblem("auditPath", text, "a.jsonl")).toBeUndefined();
});
