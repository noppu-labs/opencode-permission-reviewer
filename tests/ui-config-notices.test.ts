import { describe, expect, test } from "bun:test";
import { resolveConfig } from "../src/modules/config/services/config.ts";
import { systemOneRoutingWarnings } from "../src/modules/config/services/system-one-routing.ts";
import {
  ConfigNotices,
  type ConfigToast,
  configToast,
  sidebarLine,
} from "../src/ui/config-notices.ts";
import { config, defined } from "./helpers.ts";

const NO_REVIEWER =
  'systemOneEscalation "reasoning-first" is inactive: no escalationReviewer is configured; System One escalations still go to you';
const NOT_JEV =
  'systemOneEscalation "reasoning-first" is inactive: the reviewer model is not a System One model';
const DENIAL_NO_REVIEWER =
  "systemOneDenialReview is inactive: no escalationReviewer is configured; System One denials stay final";
const DENIAL_NOT_JEV =
  "systemOneDenialReview is inactive: the reviewer model is not a System One model";
const INVALID = "systemOneDenialReview is not a boolean; using false";
const DEGRADED = "global config escalationReviewer is invalid and was ignored";
const LUNA = "openai/gpt-6-luna";

function tracked(): { notices: ConfigNotices; toasts: ConfigToast[] } {
  const toasts: ConfigToast[] = [];
  return { notices: new ConfigNotices((toast) => toasts.push(toast)), toasts };
}

describe("sidebar line", () => {
  test.each([
    [
      [NO_REVIEWER],
      "⚠ reviewer: reasoning-first inactive (no escalationReviewer)",
    ],
    [
      [NOT_JEV],
      "⚠ reviewer: reasoning-first inactive (model is not System One)",
    ],
    [
      [DENIAL_NO_REVIEWER],
      "⚠ reviewer: denial review inactive (no escalationReviewer)",
    ],
    [
      [DENIAL_NOT_JEV],
      "⚠ reviewer: denial review inactive (model is not System One)",
    ],
    [[INVALID], `⚠ reviewer: ${INVALID}`],
    [
      [
        "openrouter/cloudflare/clef has not been benchmarked as a reviewer; see REVIEWER-MODELS.md",
      ],
      "⚠ reviewer: clef not benchmarked",
    ],
    [
      [
        "openrouter/respan/span-01 is known to reject the reviewer's request (requires a different state shape); every review will fail",
      ],
      "⚠ reviewer: span-01 is incompatible",
    ],
    [
      [NOT_JEV, DENIAL_NOT_JEV],
      "⚠ reviewer: 2 config warnings · reasoning-first inactive (model is not System One)",
    ],
  ])("shows %p as %p", (warnings, text) => {
    expect(sidebarLine(warnings, [])).toEqual({ text, tone: "warning" });
  });

  test("a degraded config leads, in the error tone", () => {
    expect(sidebarLine([NOT_JEV], [DEGRADED])).toEqual({
      text: `✕ reviewer: 2 config warnings · auto-approval disabled (${DEGRADED})`,
      tone: "error",
    });
  });

  test("the count includes what a status left out", () => {
    const warnings = [NOT_JEV, "8 more config warnings; run doctor"];
    expect(sidebarLine(warnings, [])?.text).toBe(
      "⚠ reviewer: 9 config warnings · reasoning-first inactive (model is not System One)",
    );
    expect(sidebarLine(warnings, ["2 more reasons; run doctor"])?.text).toBe(
      "✕ reviewer: 11 config warnings · auto-approval disabled (2 more reasons; run doctor)",
    );
  });

  test.each(["openai/gpt-6-luna", "opencode/jev-1.13-free"])(
    "every inert-setting warning for %p has a short label",
    (model) => {
      const warnings = systemOneRoutingWarnings(
        config({
          model,
          systemOneEscalation: "reasoning-first",
          systemOneDenialReview: true,
        }),
      );
      expect(warnings).toHaveLength(2);
      for (const warning of warnings)
        expect(sidebarLine([warning], [])?.text).not.toContain(warning);
    },
  );

  test("every routing warning has a SHORT_WARNINGS entry, not the raw fallback", () => {
    const emitted = ["openai/gpt-6-luna", "opencode/jev-1.13-free"].flatMap(
      (model) =>
        systemOneRoutingWarnings(
          config({
            model,
            systemOneEscalation: "reasoning-first",
            systemOneDenialReview: true,
          }),
        ),
    );
    expect(emitted).toHaveLength(4);
    for (const warning of emitted)
      expect(sidebarLine([warning], [])?.text).not.toBe(
        `⚠ reviewer: ${warning}`,
      );
  });

  test("every systemOneProvider warning has a short label", () => {
    const { configWarnings = [] } = resolveConfig({
      model: LUNA,
      systemOneProvider: {
        providerID: "omniroute",
        apiKeyEnv: "OPENROUTER_API_KEY",
      },
    });
    expect(
      configWarnings.map((warning) => sidebarLine([warning], [])?.text),
    ).toEqual([
      "⚠ reviewer: systemOneProvider covers every model",
      "⚠ reviewer: systemOneProvider uses a built-in key",
      "⚠ reviewer: systemOneProvider inactive",
    ]);
  });

  test("a healthy config shows no line", () => {
    expect(sidebarLine([], [])).toBeUndefined();
  });
});

/** Like both hosts: a new toast takes the place of the one on screen. */
function screen(): { notices: ConfigNotices; shown: () => ConfigToast } {
  const { notices, toasts } = tracked();
  return { notices, shown: () => defined(toasts.at(-1), "a toast") };
}

describe("config toast", () => {
  const FOO = "project config: unknown setting foo has no effect";
  const WARNING = {
    variant: "warning" as const,
    title: "Permission reviewer config",
  };
  const ERROR = {
    variant: "error" as const,
    title: "Permission reviewer config degraded",
  };
  const DISABLED = `Automatic approval is disabled: ${DEGRADED}.`;

  test.each<[string[], string[], ConfigToast | undefined]>([
    [[], [], undefined],
    [[NOT_JEV], [], { ...WARNING, message: NOT_JEV }],
    [[], [DEGRADED], { ...ERROR, message: DISABLED }],
    [[FOO], [DEGRADED], { ...ERROR, message: `${DISABLED}\n${FOO}` }],
    [
      [FOO],
      [DEGRADED, "b"],
      {
        ...ERROR,
        message: `Automatic approval is disabled: ${DEGRADED}; b.\n${FOO}`,
      },
    ],
    [["a", "b", "c"], [], { ...WARNING, message: "a\nb\nc" }],
    [
      ["a", "b", "c", "d"],
      [],
      { ...WARNING, message: "a\nb\nc\n1 more config warning; run doctor" },
    ],
    [
      ["w", "x"],
      ["a", "b", "c", "d"],
      {
        ...ERROR,
        message:
          "Automatic approval is disabled: a; b; c; d.\n2 more config warnings; run doctor",
      },
    ],
    [
      ["w", "x"],
      ["a", "b"],
      {
        ...ERROR,
        message:
          "Automatic approval is disabled: a; b.\nw\n1 more config warning; run doctor",
      },
    ],
  ])("of %j and %j", (warnings, degraded, toast) => {
    expect(configToast(warnings, degraded)).toEqual(toast);
  });

  test("counts the entries that a status left out", () => {
    expect(
      configToast(
        ["a", "b", "c", "d", "6 more config warnings; run doctor"],
        [],
      )?.message,
    ).toBe("a\nb\nc\n7 more config warnings; run doctor");
    expect(
      configToast(["9 more config warnings; run doctor"], [])?.message,
    ).toBe("9 more config warnings; run doctor");
    expect(
      configToast(
        ["9 more config warnings; run doctor"],
        ["2 more reasons; run doctor"],
      ),
    ).toEqual({
      ...ERROR,
      message:
        "Automatic approval is disabled.\n2 more reasons; run doctor\n9 more config warnings; run doctor",
    });
    expect(
      configToast(["w"], ["a", "b", "4 more reasons; run doctor"])?.message,
    ).toBe(
      "Automatic approval is disabled: a; b.\n4 more reasons; run doctor\nw",
    );
  });

  test("a warning does not take the place of a degraded reason", () => {
    const { notices, shown } = screen();
    notices.update({ configWarnings: [FOO], configDegraded: [DEGRADED] });
    expect(shown()).toEqual({ ...ERROR, message: `${DISABLED}\n${FOO}` });
  });
});

describe("config notices", () => {
  test("shows each entry in one toast per TUI session", () => {
    const { notices, toasts } = tracked();
    notices.update({ configWarnings: [NOT_JEV], configDegraded: [DEGRADED] });
    notices.update({ configWarnings: [NOT_JEV], configDegraded: [DEGRADED] });
    notices.update({});
    notices.update({ configWarnings: [NOT_JEV, DENIAL_NOT_JEV] });
    expect(toasts).toEqual([
      {
        variant: "error",
        title: "Permission reviewer config degraded",
        message: `Automatic approval is disabled: ${DEGRADED}.\n${NOT_JEV}`,
      },
      {
        variant: "warning",
        title: "Permission reviewer config",
        message: DENIAL_NOT_JEV,
      },
    ]);
  });

  test("an entry that was only counted is not shown later", () => {
    const { notices, toasts } = tracked();
    const configWarnings = ["a", "b", "c", "d", "e"];
    notices.update({ configWarnings });
    notices.update({ configWarnings: ["e", "d"] });
    notices.update({ configWarnings });
    expect(toasts).toHaveLength(1);
  });

  test("a status that leaves out more of the same list gives no second toast", () => {
    const { notices, toasts } = tracked();
    const more = (count: number): string =>
      `${count} more config warnings; run doctor`;
    notices.update({ configWarnings: ["a", "b", "c", "d", more(5)] });
    notices.update({ configWarnings: ["a", "b", more(7)] });
    notices.update({ configWarnings: [more(9)] });
    expect(toasts).toHaveLength(1);
    expect(notices.sidebar()?.text).toBe(`⚠ reviewer: ${more(9)}`);
  });

  test("a status whose lists are cut after a whole one gives no second toast", () => {
    const { notices, toasts } = tracked();
    const reasons = ["r", "s"];
    notices.update({
      configWarnings: ["a", "b", "c"],
      configDegraded: reasons,
    });
    notices.update({
      configWarnings: ["a", "b", "1 more config warning; run doctor"],
      configDegraded: reasons,
    });
    notices.update({
      configWarnings: ["3 more config warnings; run doctor"],
      configDegraded: ["2 more reasons; run doctor"],
    });
    expect(toasts).toHaveLength(1);
  });

  test("a cut list with more entries than before gives a toast", () => {
    const { notices, toasts } = tracked();
    notices.update({ configWarnings: ["a", "b"] });
    notices.update({
      configWarnings: ["a", "2 more config warnings; run doctor"],
    });
    expect(toasts.map(({ message }) => message)).toEqual([
      "a\nb",
      "2 more config warnings; run doctor",
    ]);
  });

  test("absent lists clear the sidebar line", () => {
    const { notices } = tracked();
    notices.update({ configWarnings: [NOT_JEV] });
    expect(notices.sidebar()?.tone).toBe("warning");
    notices.update({});
    expect(notices.sidebar()).toBeUndefined();
  });

  test("refresh reads the status RPC, keeps only strings, and survives a failed call", async () => {
    const { notices, toasts } = tracked();
    const live = new AbortController();
    expect(
      await notices.refresh(
        async () => ({
          configWarnings: [NOT_JEV, 1],
          configDegraded: "broken",
        }),
        live.signal,
      ),
    ).toBe(true);
    expect(toasts.map((toast) => toast.message)).toEqual([NOT_JEV]);
    expect(
      await notices.refresh(async () => {
        throw new Error("no status method");
      }, live.signal),
    ).toBe(false);
    expect(notices.sidebar()?.text).toContain("model is not System One");
    live.abort();
    expect(
      await notices.refresh(async () => ({ configWarnings: [] }), live.signal),
    ).toBe(false);
    expect(notices.sidebar()).toBeDefined();
  });

  test("refresh keeps the reasoning reviewer's model, and reset drops it with the lists", async () => {
    const { notices } = tracked();
    const live = new AbortController();
    expect(notices.reasoningModel).toBeUndefined();
    await notices.refresh(
      async () => ({
        escalationReviewerModel: LUNA,
        configWarnings: [NOT_JEV],
      }),
      live.signal,
    );
    expect(notices.reasoningModel).toBe(LUNA);
    notices.reset();
    expect(notices.reasoningModel).toBeUndefined();
    expect(notices.sidebar()).toBeUndefined();
    await notices.refresh(
      async () => ({ escalationReviewerModel: 7 }),
      live.signal,
    );
    expect(notices.reasoningModel).toBeUndefined();
  });

  test("a failed or dropped refresh keeps the model it had", async () => {
    const { notices } = tracked();
    const live = new AbortController();
    await notices.refresh(
      async () => ({ escalationReviewerModel: LUNA }),
      live.signal,
    );
    await notices.refresh(async () => {
      throw new Error("offline");
    }, live.signal);
    expect(notices.reasoningModel).toBe(LUNA);
    live.abort();
    await notices.refresh(
      async () => ({ escalationReviewerModel: "openai/other" }),
      live.signal,
    );
    expect(notices.reasoningModel).toBe(LUNA);
  });
});
