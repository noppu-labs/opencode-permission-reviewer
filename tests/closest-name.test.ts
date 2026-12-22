import { describe, expect, test } from "bun:test";
import { TRUST_BOUNDARY_KEYS } from "../src/modules/config/services/trust-boundary-keys.ts";
import { closestName } from "../src/utils/closest-name.ts";

const SETTINGS: string[] = [...TRUST_BOUNDARY_KEYS];

describe("closestName", () => {
  test.each([
    ["modle", "model"],
    ["Model", "model"],
    ["enforcmentMode", "enforcementMode"],
    ["timeout", "timeoutMs"],
    ["aduit", "audit"],
    ["policyRule", "policyRules"],
    ["riskpolicy", "riskPolicy"],
  ])("finds the setting %s was meant to be", (name, setting) => {
    expect(closestName(name, SETTINGS)).toBe(setting);
  });

  test.each(["foo", "lo", "policies", "schema", ""])(
    "suggests nothing for %p",
    (name) => {
      expect(closestName(name, SETTINGS)).toBeUndefined();
    },
  );

  test("finds a short name one letter away", () => {
    expect(closestName("whn", ["id", "effect", "when"])).toBe("when");
  });

  test("counts a swap of two neighbours as one change", () => {
    expect(closestName("abdc", ["abcd"])).toBe("abcd");
    expect(closestName("abdcx", ["abcd"])).toBeUndefined();
  });

  test("suggests nothing on a tie", () => {
    expect(closestName("lax", ["max", "tax"])).toBeUndefined();
  });

  test("ignores a name over 40 characters", () => {
    const name = "a".repeat(41);
    expect(closestName(name, [name])).toBeUndefined();
    expect(closestName(name.slice(1), [name])).toBe(name);
  });
});
