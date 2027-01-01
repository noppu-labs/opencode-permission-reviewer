import { describe, expect, test } from "bun:test";
import { resolveConfig } from "../src/modules/config/services/config.ts";
import { systemOneRoutingWarnings } from "../src/modules/config/services/system-one-routing.ts";
import { shortWarning } from "../src/ui/short-warning.ts";
import { defined } from "./helpers.ts";

const JEV = "opencode/jev-1";
const REVIEWER = { model: "openai/gpt-6-luna" };
const BOTH_ON = {
  systemOneEscalation: "reasoning-first",
  systemOneDenialReview: true,
};

describe("short config warnings", () => {
  test.each([
    [
      "reasoningReviewerAllowStrictness",
      "allow strictness invalid (using strict)",
    ],
    ["sessionSteeringStrictness", "session steering invalid (using strict)"],
  ])(
    "the short %s label matches the warning the loader emits",
    (key, label) => {
      const warnings = resolveConfig({ [key]: "loose" }).configWarnings ?? [];
      expect(warnings).toHaveLength(1);
      expect(shortWarning(defined(warnings[0], "warning"))).toBe(label);
    },
  );

  test.each([
    [
      "escalation with no reviewer",
      "systemOneEscalation",
      { model: JEV },
      "reasoning-first inactive (no escalationReviewer)",
    ],
    [
      "escalation on a model that is not System One",
      "systemOneEscalation",
      { escalationReviewer: REVIEWER },
      "reasoning-first inactive (model is not System One)",
    ],
    [
      "denial review with no reviewer",
      "systemOneDenialReview",
      { model: JEV },
      "denial review inactive (no escalationReviewer)",
    ],
    [
      "denial review on a model that is not System One",
      "systemOneDenialReview",
      { escalationReviewer: REVIEWER },
      "denial review inactive (model is not System One)",
    ],
  ])(
    "short label for %s comes from the warning",
    (_name, setting, patch, expected) => {
      const warning = systemOneRoutingWarnings(
        resolveConfig({ ...BOTH_ON, ...patch }),
      ).find((text) => text.startsWith(setting));
      expect(shortWarning(defined(warning, "warning"))).toBe(expected);
    },
  );
});
