import { describe, expect, test } from "bun:test";
import { resolveConfig } from "../src/modules/config/services/config.ts";
import { systemOneRoutingWarnings } from "../src/modules/config/services/system-one-routing.ts";
import { createUiStatus } from "../src/modules/status/models/ui-protocol.ts";
import { shortWarning } from "../src/ui/short-warning.ts";
import { defined, request } from "./helpers.ts";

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
    ["otherPluginAskStrictness", "other plugin ask invalid (using strict)"],
  ])(
    "the short %s label matches the warning the loader emits",
    (key, label) => {
      const warnings = resolveConfig({ [key]: "loose" }).configWarnings ?? [];
      expect(warnings).toHaveLength(1);
      expect(shortWarning(defined(warnings[0], "warning"))).toBe(label);
    },
  );

  test("short label for a provider that cannot review a followed session", () => {
    const warnings =
      resolveConfig({
        systemOneProvider: { providerID: "omniroute", modelIDs: ["d"] },
      }).configWarnings ?? [];
    const warning = warnings.find((text) =>
      text.startsWith("systemOneProvider does not review:"),
    );
    expect(shortWarning(defined(warning, "warning"))).toBe(
      "systemOneProvider does not review",
    );
  });

  test.each([{}, { modelIDs: ["d"] }])(
    "OpenCode 1 shows that warning in full for a 40-character provider: %j",
    (models) => {
      const { configWarnings = [] } = resolveConfig({
        systemOneProvider: { providerID: "p".repeat(40), ...models },
      });
      const warning = defined(
        configWarnings.find((text) =>
          text.startsWith("systemOneProvider does not review:"),
        ),
        "warning",
      );
      expect(warning).toContain("Remove systemOneProvider");
      const status = createUiStatus(request(), "manual", {
        model: "session",
        variant: "default",
        timeoutMs: 120_000,
        configWarnings,
      });
      expect(status.configWarnings).toContain(warning);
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
