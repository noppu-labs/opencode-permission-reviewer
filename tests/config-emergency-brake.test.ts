import { describe, expect, test } from "bun:test";
import {
  activeBrakeRules,
  DEFAULT_EMERGENCY_BRAKE,
  normalizeHostPattern,
  sameBrakeSettings,
} from "../src/kernel/emergency-brake-settings.ts";
import { resolveEmergencyBrake } from "../src/modules/config/models/config-emergency-brake.ts";
import { resolveConfig } from "../src/modules/config/services/config.ts";

describe("resolveEmergencyBrake", () => {
  test("absent config resolves to the defaults without warnings", () => {
    expect(resolveEmergencyBrake(undefined)).toEqual({
      settings: DEFAULT_EMERGENCY_BRAKE,
      warnings: [],
    });
  });

  test("valid entries are kept, invalid hosts warn, duplicates collapse", () => {
    const { settings, warnings } = resolveEmergencyBrake({
      enabled: false,
      rules: { credentialExport: false, bogus: false },
      trustedHosts: [
        "  OmniRoute.Linksy.AU. ",
        "*.example.com",
        "omniroute.linksy.au",
        "*",
        "10.0.0.1",
        "host:8080",
        "https://x.com",
        7,
      ],
    });
    expect(settings).toEqual({
      enabled: false,
      rules: {
        systemDestruction: true,
        deviceDestruction: true,
        credentialExport: false,
      },
      trustedHosts: ["omniroute.linksy.au", "*.example.com"],
    });
    expect(warnings).toHaveLength(5);
    expect(warnings[0]).toBe(
      'emergencyBrake.trustedHosts: "*" is not a host pattern and was ignored',
    );
    expect(warnings[4]).toBe(
      'emergencyBrake.trustedHosts: "7" is not a host pattern and was ignored',
    );
  });

  test("wrong types fall back to the defaults for those fields", () => {
    expect(
      resolveEmergencyBrake({
        enabled: "no",
        rules: [],
        trustedHosts: "a.b",
      }),
    ).toEqual({ settings: DEFAULT_EMERGENCY_BRAKE, warnings: [] });
  });

  test("a resolved result does not share state with the defaults", () => {
    const { settings } = resolveEmergencyBrake(undefined);
    expect(settings.rules).not.toBe(DEFAULT_EMERGENCY_BRAKE.rules);
  });
});

describe("normalizeHostPattern", () => {
  test.each([
    ["a.b", "a.b"],
    ["*.a.b", "*.a.b"],
    ["A.B.", "a.b"],
  ])("%s normalizes to %s", (text, expected) => {
    expect(normalizeHostPattern(text)).toBe(expected);
  });

  test.each([
    "localhost",
    "*.com",
    "-a.b",
    "10.0.0.1",
    "*",
    "a.b:443",
    "[::1]",
    "ä.com",
  ])("%s is not a host pattern", (text) => {
    expect(normalizeHostPattern(text)).toBeUndefined();
  });
});

describe("activeBrakeRules", () => {
  test("is empty when the brake is disabled", () => {
    expect(
      activeBrakeRules({ ...DEFAULT_EMERGENCY_BRAKE, enabled: false }).size,
    ).toBe(0);
  });

  test("lists the rules left on", () => {
    expect([
      ...activeBrakeRules({
        ...DEFAULT_EMERGENCY_BRAKE,
        rules: { ...DEFAULT_EMERGENCY_BRAKE.rules, deviceDestruction: false },
      }),
    ]).toEqual(["systemDestruction", "credentialExport"]);
  });
});

describe("sameBrakeSettings", () => {
  test("compares enabled, every rule and the host list", () => {
    const base = resolveEmergencyBrake({ trustedHosts: ["a.b"] }).settings;
    expect(
      sameBrakeSettings(
        base,
        resolveEmergencyBrake({ trustedHosts: ["a.b"] }).settings,
      ),
    ).toBe(true);
    for (const other of [
      { enabled: false, trustedHosts: ["a.b"] },
      { rules: { credentialExport: false }, trustedHosts: ["a.b"] },
      { trustedHosts: ["a.c"] },
      { trustedHosts: [] },
    ]) {
      expect(
        sameBrakeSettings(base, resolveEmergencyBrake(other).settings),
      ).toBe(false);
    }
  });
});

describe("resolveConfig", () => {
  test("defaults the brake and reports its warnings", () => {
    expect(resolveConfig({}).emergencyBrake).toEqual(DEFAULT_EMERGENCY_BRAKE);
    expect(
      resolveConfig({ emergencyBrake: { trustedHosts: ["*"] } }).configWarnings,
    ).toContain(
      'emergencyBrake.trustedHosts: "*" is not a host pattern and was ignored',
    );
  });

  test("emergencyBrake is the last key before configDegraded", () => {
    const keys = Object.keys(resolveConfig({ configDegraded: ["x"] }));
    expect(keys.slice(-2)).toEqual(["emergencyBrake", "configDegraded"]);
  });
});
