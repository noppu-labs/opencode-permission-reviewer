import { describe, expect, test } from "bun:test";
import { CONFIDENCE_FLOORS } from "../src/modules/config/models/config-knobs.ts";
import { resolvePanelSettings } from "../src/modules/config/services/panel-settings.ts";
import {
  harness,
  options,
  pickRowIn,
  prompted,
  type Script,
  sectionedRows,
  withDefaults,
} from "./permissions-menu-harness.ts";

const OBSERVE = {
  enforcementMode: "observe",
  escalationMode: "manual",
} as const;
const ENFORCE = {
  enforcementMode: "enforce",
  escalationMode: "manual",
} as const;
const RESTART_TOAST =
  "Saved to the global file. Applies when OpenCode restarts, unless a project or inline setting decides it.";
const DENY = { enforcementMode: "observe", escalationMode: "deny" } as const;

function file(settings: typeof OBSERVE | typeof ENFORCE | typeof DENY): Script {
  return { panelFile: { status: "ok", settings } };
}

/** Opens the main menu, then Safety modes, then the row `key`, then answers
 *  `choice` in the value dialog. The remaining dialogs dismiss. */
function pickRow(
  key: string,
  choice: string,
  more: Script = {},
): ReturnType<typeof harness> {
  return harness({ ...more, selects: ["section:safety", key, choice] });
}

describe("the safety modes section", () => {
  test("the main menu lists Safety modes under Settings and keeps the brake rows", async () => {
    const t = harness({});
    await t.run();
    const rows = sectionedRows(t.selectCalls[0]?.options ?? []);
    expect(rows.at(0)).toEqual(["Emergency brake", "Enabled  on", "enabled"]);
    expect(rows.slice(-6)).toEqual([
      ["Settings", "Safety modes ›", "section:safety"],
      ["Settings", "Reviewer ›", "section:reviewer"],
      ["Settings", "Thresholds ›", "section:thresholds"],
      ["Settings", "Timing ›", "section:timing"],
      ["Settings", "Audit and debug ›", "section:audit"],
      ["Settings", "Providers ›", "section:providers"],
    ]);
    expect(rows).toHaveLength(12);
    expect(rows[5]).toEqual([
      "Reviewer config",
      "Ask before config changes  on",
      "protectedConfig",
    ]);
  });

  test("the section lists its rows with hints and returns to the main menu when dismissed", async () => {
    const t = harness({ selects: ["section:safety", undefined] });
    await t.run();
    const section = t.selectCalls[1];
    expect(section?.title).toBe("Safety modes");
    expect(options(section)).toEqual([
      "Enforcement mode  observe",
      "Escalation mode  manual",
      "Session changes  balanced",
      "Other plugins' questions  balanced",
    ]);
    expect(section?.options[0]).toMatchObject({
      description: expect.stringContaining("enforce"),
    });
    expect(t.selectCalls.map((call) => call.title)).toEqual([
      "Permission reviewer",
      "Safety modes",
      "Permission reviewer",
    ]);
  });

  test("enforce to observe asks first, then writes", async () => {
    const t = pickRow("enforcementMode", "observe", {
      ...file(ENFORCE),
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain("never enforces");
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "enforcementMode", value: "observe" },
    ]);
  });

  test("a declined loosening writes nothing", async () => {
    const t = pickRow("enforcementMode", "observe", {
      ...file(ENFORCE),
      confirms: [false],
    });
    await t.run();
    expect(t.confirmCalls).toHaveLength(1);
    expect(t.panelWrites).toEqual([]);
    expect(t.toasts).toEqual([]);
  });

  test("a dismissed loosening writes nothing", async () => {
    const t = pickRow("escalationMode", "manual", {
      ...file(DENY),
      confirms: [undefined],
    });
    await t.run();
    expect(t.panelWrites).toEqual([]);
  });

  test("deny to manual asks first", async () => {
    const t = pickRow("escalationMode", "manual", {
      ...file(DENY),
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain("can stall on a prompt");
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "escalationMode", value: "manual" },
    ]);
  });

  test("observe to enforce writes without a confirmation", async () => {
    const t = pickRow("enforcementMode", "enforce", file(OBSERVE));
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "enforcementMode", value: "enforce" },
    ]);
  });

  test("the value dialog marks the file value as current", async () => {
    const t = pickRow("enforcementMode", "enforce", file(ENFORCE));
    await t.run();
    expect(t.selectCalls[2]?.title).toBe("Enforcement mode");
    expect(t.selectCalls[2]?.current).toBe("enforce");
    expect(options(t.selectCalls[2])).toEqual(["observe", "enforce"]);
  });

  test("choosing the value already stored writes nothing and says so", async () => {
    const t = pickRow("enforcementMode", "enforce", file(ENFORCE));
    await t.run();
    expect(t.panelWrites).toEqual([]);
    expect(t.toasts).toEqual([
      {
        variant: "success",
        message: "Enforcement mode is already enforce. Nothing was changed.",
      },
    ]);
  });

  test("running enforce with file observe: choosing enforce writes (file is the reference)", async () => {
    const t = pickRow("enforcementMode", "enforce", {
      ...file(OBSERVE),
      panel: [ENFORCE],
    });
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toHaveLength(1);
  });

  test("running observe with file enforce: choosing observe confirms", async () => {
    const t = pickRow("enforcementMode", "observe", {
      ...file(ENFORCE),
      panel: [OBSERVE],
      confirms: [false],
    });
    await t.run();
    expect(t.confirmCalls).toHaveLength(1);
    expect(t.panelWrites).toEqual([]);
  });

  test("a file that changed after the menu opened is what a loosening is confirmed against", async () => {
    // The section opened with observe stored; by the time the value is
    // picked the file says enforce, so picking observe now loosens it.
    const t = pickRow("enforcementMode", "observe", {
      panelFiles: [
        { status: "ok", settings: OBSERVE },
        { status: "ok", settings: ENFORCE },
      ],
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls).toHaveLength(1);
    expect(t.panelWrites).toHaveLength(1);
  });

  test("the same change declined writes nothing when the file changed", async () => {
    const t = pickRow("enforcementMode", "observe", {
      panelFiles: [
        { status: "ok", settings: OBSERVE },
        { status: "ok", settings: ENFORCE },
      ],
      confirms: [false],
    });
    await t.run();
    expect(t.confirmCalls).toHaveLength(1);
    expect(t.panelWrites).toEqual([]);
  });

  test("the write is based on the settings the confirmation was read from", async () => {
    const t = pickRow("enforcementMode", "observe", {
      panelFiles: [
        { status: "ok", settings: OBSERVE },
        { status: "ok", settings: ENFORCE },
      ],
      confirms: [true],
    });
    await t.run();
    expect(t.panelExpected).toEqual([ENFORCE]);
  });

  test("a write refused because the file changed while saving shows that and nothing else", async () => {
    const t = pickRow("enforcementMode", "observe", {
      ...file(ENFORCE),
      confirms: [true],
      panelWriteResult: {
        ok: false,
        message: "the settings file changed while saving",
      },
    });
    await t.run();
    expect(t.toasts).toEqual([
      {
        variant: "error",
        message:
          "Could not save enforcement mode: the settings file changed while saving",
      },
    ]);
  });

  test("a file that cannot be read when saving shows an error and writes nothing", async () => {
    const t = pickRow("enforcementMode", "enforce", {
      panelFiles: [
        { status: "ok", settings: OBSERVE },
        { status: "error", message: "gone" },
      ],
    });
    await t.run();
    expect(t.panelWrites).toEqual([]);
    // The section also fails to reopen on the same unreadable file.
    expect(t.toasts[0]).toEqual({
      variant: "error",
      message: "Could not read the settings: gone",
    });
  });

  test("a row shows the file value when it differs from the running one", async () => {
    const t = harness({
      ...file(ENFORCE),
      panel: [OBSERVE],
      selects: ["section:safety", undefined],
    });
    await t.run();
    expect(options(t.selectCalls[1])[0]).toBe(
      "Enforcement mode  observe · file: enforce",
    );
    expect(options(t.selectCalls[1])[1]).toBe("Escalation mode  manual");
  });

  test("with no server answer the rows show the file value and say the running value is unknown", async () => {
    const t = harness({
      ...file(ENFORCE),
      panel: [undefined],
      selects: ["section:safety", undefined],
    });
    await t.run();
    expect(options(t.selectCalls[1])[0]).toBe(
      "Enforcement mode  enforce · running value unknown",
    );
  });

  test("a file read error shows an error toast and leaves the section", async () => {
    const t = harness({
      panelFile: { status: "error", message: "bad file" },
      selects: ["section:safety", undefined],
    });
    await t.run();
    expect(t.toasts).toEqual([
      { variant: "error", message: "Could not read the settings: bad file" },
    ]);
    expect(t.selectCalls.map((call) => call.title)).toEqual([
      "Permission reviewer",
      "Permission reviewer",
    ]);
  });

  test("a restart key save toasts the restart text and does not poll", async () => {
    const t = pickRow("enforcementMode", "enforce", file(OBSERVE));
    await t.run();
    expect(t.toasts).toEqual([
      {
        variant: "success",
        message: RESTART_TOAST,
      },
    ]);
    expect(t.waits).toEqual([]);
  });

  test("a project or inline value that equals the file value still gets the hedged restart text", async () => {
    // Running equals the stored value, but that may be a project or inline
    // value: the save cannot promise the file decides it.
    const t = pickRow("enforcementMode", "enforce", {
      ...file(OBSERVE),
      panel: [OBSERVE],
    });
    await t.run();
    expect(t.toasts).toEqual([{ variant: "success", message: RESTART_TOAST }]);
  });

  test("a restart key whose running value differs from the file still gets the restart text", async () => {
    const t = pickRow("enforcementMode", "enforce", {
      ...file(OBSERVE),
      panel: [ENFORCE],
    });
    await t.run();
    expect(t.toasts).toEqual([{ variant: "success", message: RESTART_TOAST }]);
    expect(options(t.selectCalls[1])[0]).toBe(
      "Enforcement mode  enforce · file: observe",
    );
  });

  test("a panel write error shows an error toast with the message", async () => {
    const t = pickRow("enforcementMode", "enforce", {
      ...file(OBSERVE),
      panelWriteResult: { ok: false, message: "disk full" },
    });
    await t.run();
    expect(t.toasts).toEqual([
      {
        variant: "error",
        message: "Could not save enforcement mode: disk full",
      },
    ]);
  });

  test("a live key save polls until the server reports the value, then toasts 'Applies to the next review.'", async () => {
    const t = pickRow("enforcementMode", "enforce", {
      ...file(OBSERVE),
      live: ["enforcementMode"],
      panel: [OBSERVE, OBSERVE, OBSERVE, OBSERVE, ENFORCE],
    });
    await t.run();
    expect(t.toasts).toEqual([
      { variant: "success", message: "Applies to the next review." },
    ]);
    expect(t.waits).toEqual([500, 500]);
  });

  test("a live key whose server never catches up toasts the stale-server text", async () => {
    const t = pickRow("enforcementMode", "enforce", {
      ...file(OBSERVE),
      live: ["enforcementMode"],
      panel: [OBSERVE],
    });
    await t.run();
    expect(t.waits).toHaveLength(4);
    expect(t.toasts).toHaveLength(1);
    expect(t.toasts[0]).toMatchObject({ variant: "warning" });
    expect(t.toasts[0]?.message).toContain("still using the old settings");
  });

  test("a live key with a silent server only says it was saved", async () => {
    const t = pickRow("enforcementMode", "enforce", {
      ...file(OBSERVE),
      live: ["enforcementMode"],
      panel: [undefined],
    });
    await t.run();
    expect(t.toasts).toEqual([
      { variant: "success", message: "Saved to the global file." },
    ]);
  });

  test("a live key whose running value already differs from the file is not waited for", async () => {
    // Something else (a project layer, an inline option) decides the running
    // value, so polling for the saved value would only end in a false warning.
    const t = pickRow("enforcementMode", "enforce", {
      ...file(OBSERVE),
      live: ["enforcementMode"],
      panel: [ENFORCE],
    });
    await t.run();
    expect(t.waits).toEqual([]);
    expect(t.toasts).toEqual([
      { variant: "success", message: "Saved to the global file." },
    ]);
  });

  test("a live key is judged against the file as read when saving, not when the section opened", async () => {
    // Opened with observe stored; by the pick the file says enforce and the
    // server runs enforce. Picking observe loosens, and the server then catches
    // up: judged against the stale open-time file it would look overridden.
    const t = pickRow("enforcementMode", "observe", {
      panelFiles: [
        { status: "ok", settings: OBSERVE },
        { status: "ok", settings: ENFORCE },
      ],
      live: ["enforcementMode"],
      panel: [ENFORCE, ENFORCE, OBSERVE],
      confirms: [true],
    });
    await t.run();
    expect(t.toasts).toEqual([
      { variant: "success", message: "Applies to the next review." },
    ]);
  });

  test("a brake save still polls five times and warns when stale", async () => {
    const t = harness({
      selects: ["deviceDestruction", "on"],
      server: [
        {
          enabled: true,
          rules: {
            systemDestruction: true,
            deviceDestruction: false,
            credentialExport: true,
          },
          trustedHosts: [],
        },
      ],
    });
    await t.run();
    expect(t.writes).toHaveLength(1);
    expect(t.waits).toEqual([500, 500, 500, 500]);
    expect(t.toasts.at(-1)?.variant).toBe("warning");
  });
});

describe("the reviewer config row", () => {
  test("turning Ask before config changes off asks first and ends with the restart toast", async () => {
    const t = harness({
      selects: ["protectedConfig", "off", undefined],
      confirms: [true],
    });
    await t.run();
    expect(t.selectCalls[1]?.title).toBe("Ask before config changes");
    expect(t.selectCalls[1]?.current).toBe("on");
    expect(t.confirmCalls).toHaveLength(1);
    expect(t.confirmCalls[0]?.message).toBe(
      "Ask before config changes would change from on to off. Requests that could change the reviewer's own config will go to the reviewer model instead of to you. A change there can switch protections off.",
    );
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "protectedConfigEscalation", value: false },
    ]);
    expect(t.toasts).toEqual([{ variant: "success", message: RESTART_TOAST }]);
    expect(t.waits).toEqual([]);
  });

  test("turning Ask before config changes on does not ask", async () => {
    const t = harness({
      ...withDefaults({ protectedConfigEscalation: false }),
      selects: ["protectedConfig", "on", undefined],
    });
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "protectedConfigEscalation", value: true },
    ]);
  });
});

describe("the reviewer section", () => {
  test("lists its rows with the stored values and 'not set' for an absent escalation model", async () => {
    const t = harness({
      ...withDefaults(),
      selects: ["section:reviewer", undefined],
    });
    await t.run();
    const rows = options(t.selectCalls[1]);
    expect(rows.slice(0, -1)).toEqual([
      "Reviewer model  session (follows your session)",
      "Reasoning variant  default",
      "Escalation reviewer model  not set",
      "System One escalation  standard",
      "System One denial review  off",
    ]);
    expect(rows.slice(-1)).toEqual([
      "Reasoning reviewer allow strictness  balanced",
    ]);
  });

  test("a model typed in the prompt is written trimmed", async () => {
    const t = prompted("reviewer", "model", "  acme/m-1 ", withDefaults());
    await t.run();
    expect(t.promptCalls[0]).toMatchObject({
      title: "Reviewer model",
      value: "session",
    });
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "model", value: "acme/m-1" },
    ]);
  });

  test("a model without a slash is refused with the shape and nothing is written", async () => {
    const t = prompted("reviewer", "model", "nope", withDefaults());
    await t.run();
    expect(t.panelWrites).toEqual([]);
    expect(t.toasts[0]).toMatchObject({ variant: "warning" });
    expect(t.toasts[0]?.message).toContain("provider/model");
  });

  test("a blank text refuses and writes nothing; a dismissed prompt says nothing", async () => {
    const blank = prompted("reviewer", "variant", "   ", withDefaults());
    await blank.run();
    expect(blank.panelWrites).toEqual([]);
    expect(blank.toasts[0]?.message).toContain("non-empty");
    const dismissed = prompted(
      "reviewer",
      "variant",
      undefined,
      withDefaults(),
    );
    await dismissed.run();
    expect(dismissed.panelWrites).toEqual([]);
    expect(dismissed.toasts).toEqual([]);
  });

  test("an unset escalation model goes straight to the prompt", async () => {
    const t = prompted(
      "reviewer",
      "escalationReviewerModel",
      "a/b",
      withDefaults(),
    );
    await t.run();
    expect(t.selectCalls.map((call) => call.title)).not.toContain(
      "Escalation reviewer model",
    );
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "escalationReviewerModel", value: "a/b" },
    ]);
  });

  test("a set escalation model offers to change or remove it", async () => {
    const t = harness({
      ...withDefaults({ escalationReviewerModel: "a/b" }),
      selects: ["section:reviewer", "escalationReviewerModel", "set"],
      prompts: ["c/d"],
    });
    await t.run();
    expect(options(t.selectCalls[2])).toEqual([
      "Change…",
      "Remove the escalation reviewer",
    ]);
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "escalationReviewerModel", value: "c/d" },
    ]);
  });

  test("removing the escalation model says it removes the whole entry, then writes an unset", async () => {
    const t = harness({
      ...withDefaults({ escalationReviewerModel: "a/b" }),
      selects: ["section:reviewer", "escalationReviewerModel", "unset"],
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain(
      "whole escalationReviewer entry",
    );
    expect(t.panelWrites).toEqual([
      { kind: "unset", key: "escalationReviewerModel" },
    ]);
  });

  test("declining the removal writes nothing", async () => {
    const t = harness({
      ...withDefaults({ escalationReviewerModel: "a/b" }),
      selects: ["section:reviewer", "escalationReviewerModel", "unset"],
      confirms: [false],
    });
    await t.run();
    expect(t.panelWrites).toEqual([]);
  });

  test("turning denial review on asks first, then reports the loader's new warnings", async () => {
    const warning =
      "systemOneDenialReview is inactive: the reviewer model is not a System One model";
    const t = pickRowIn("reviewer", "systemOneDenialReview", "on", {
      ...withDefaults(),
      confirms: [true],
      warnings: [warning],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain("can allow them");
    expect(t.panelWrites).toHaveLength(1);
    expect(t.toasts.map((toast) => [toast.variant, toast.message])).toEqual([
      ["success", RESTART_TOAST],
      ["warning", warning],
    ]);
  });

  test("turning denial review off does not ask", async () => {
    const t = pickRowIn("reviewer", "systemOneDenialReview", "off", {
      ...withDefaults({ systemOneDenialReview: true }),
    });
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toHaveLength(1);
  });
});

describe("the thresholds section", () => {
  test("shows the loader's defaults when unset", async () => {
    const t = harness({
      ...withDefaults(),
      selects: ["section:thresholds", undefined],
    });
    await t.run();
    expect(options(t.selectCalls[1])).toEqual([
      "Confidence threshold  0.7",
      "System One confidence  0.4",
      "System One reasoning  0.38",
      "System One supporting confidence  0.3",
      "System One intent scope  0.5",
      "System One incomplete evidence  0.7",
    ]);
    const scope = prompted(
      "thresholds",
      "systemOneScopeAlignmentThreshold",
      undefined,
      withDefaults(),
    );
    await scope.run();
    expect(scope.promptCalls[0]).toMatchObject({
      description: expect.stringContaining("withinIntentScope"),
    });
  });

  test("a number that does not parse writes nothing and toasts the bounds", async () => {
    const t = prompted(
      "thresholds",
      "confidenceThreshold",
      "0.5abc",
      withDefaults(),
    );
    await t.run();
    expect(t.panelWrites).toEqual([]);
    expect(t.toasts[0]?.message).toContain("0.5 to 1");
  });

  test("a number out of bounds writes nothing and toasts the bounds", async () => {
    const t = prompted(
      "thresholds",
      "confidenceThreshold",
      "0.4",
      withDefaults(),
    );
    await t.run();
    expect(t.panelWrites).toEqual([]);
    expect(t.toasts[0]?.message).toContain("0.5 to 1");
  });

  test("a digit string that overflows is refused with the bounds", async () => {
    const t = prompted(
      "thresholds",
      "systemOneReasoningThreshold",
      "9".repeat(400),
      withDefaults(),
    );
    await t.run();
    expect(t.panelWrites).toEqual([]);
    expect(t.toasts[0]?.message).toContain("0 to 1");
  });

  test("lowering confirms with the current and new value in the message", async () => {
    const t = prompted("thresholds", "confidenceThreshold", "0.6", {
      ...withDefaults(),
      confirms: [true],
    });
    await t.run();
    const message = t.confirmCalls[0]?.message ?? "";
    expect(message).toContain("0.7");
    expect(message).toContain("0.6");
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "confidenceThreshold", value: 0.6 },
    ]);
  });

  test("a declined lowering writes nothing", async () => {
    const t = prompted("thresholds", "confidenceThreshold", "0.6", {
      ...withDefaults(),
      confirms: [false],
    });
    await t.run();
    expect(t.panelWrites).toEqual([]);
  });

  test("raising writes without a confirmation", async () => {
    const t = prompted(
      "thresholds",
      "confidenceThreshold",
      "0.9",
      withDefaults(),
    );
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "confidenceThreshold", value: 0.9 },
    ]);
  });

  test("the prompt starts from the stored value", async () => {
    const t = prompted(
      "thresholds",
      "systemOneScopeAlignmentThreshold",
      "0.5",
      withDefaults(),
    );
    await t.run();
    expect(t.promptCalls[0]).toMatchObject({ value: "0.5" });
    expect(t.panelWrites).toEqual([]);
  });
});

describe("review fixes", () => {
  test("lowering any of the six thresholds asks first, naming the old and new value", async () => {
    const defaults = resolvePanelSettings({});
    for (const [name, [min]] of Object.entries(CONFIDENCE_FLOORS)) {
      const key = name as keyof typeof CONFIDENCE_FLOORS;
      const from = defaults[key];
      const t = prompted("thresholds", key, String(min), {
        ...withDefaults(),
        confirms: [true],
      });
      await t.run();
      expect(t.confirmCalls).toHaveLength(1);
      expect(t.confirmCalls[0]?.message).toContain(`from ${from} to ${min}`);
      expect(t.panelWrites).toEqual([{ kind: "set", key, value: min }]);
    }
  });

  test("System One escalation standard to reasoning-first asks first", async () => {
    const t = pickRowIn("reviewer", "systemOneEscalation", "reasoning-first", {
      ...withDefaults(),
      confirms: [false],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain(
      "go to the escalation reviewer first",
    );
    expect(t.panelWrites).toEqual([]);
  });

  test("System One escalation reasoning-first to standard does not ask", async () => {
    const t = pickRowIn("reviewer", "systemOneEscalation", "standard", {
      ...withDefaults({ systemOneEscalation: "reasoning-first" }),
    });
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toHaveLength(1);
  });

  for (const [key, row] of [
    ["model", "model"],
    ["escalationReviewerModel", "escalationReviewerModel"],
  ] as const) {
    for (const bad of ["a/", "/b", "a//"]) {
      test(`${key} ${bad} is refused and nothing is written`, async () => {
        const t = prompted("reviewer", row, bad, withDefaults());
        await t.run();
        expect(t.panelWrites).toEqual([]);
        expect(t.toasts[0]?.message).toContain("provider/model");
      });
    }
  }
});

describe("the session reviewer model row", () => {
  test("spells out that session follows the session for running and stored values", async () => {
    const row = async (file: string, running: string): Promise<string> => {
      const t = harness({
        panelFile: {
          status: "ok",
          settings: resolvePanelSettings({ model: file }),
        },
        panel: [resolvePanelSettings({ model: running })],
        selects: ["section:reviewer", undefined],
      });
      await t.run();
      return options(t.selectCalls[1])[0] ?? "";
    };
    expect(await row("session", "session")).toBe(
      "Reviewer model  session (follows your session)",
    );
    expect(await row("a/b", "session")).toBe(
      "Reviewer model  session (follows your session) · file: a/b",
    );
    expect(await row("session", "a/b")).toBe(
      "Reviewer model  a/b · file: session (follows your session)",
    );
  });
});
