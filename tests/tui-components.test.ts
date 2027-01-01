import { afterEach, describe, expect, test } from "bun:test";
import {
  createUiStatus,
  type ReviewUiStatus,
} from "../src/modules/status/models/ui-protocol.ts";
import { request } from "./helpers.ts";
import {
  ConfigNoticeSlot,
  ReviewOverlay,
  ReviewProgress,
  ReviewResult,
  testRender,
} from "./tui-loader.ts";

const THEME = {
  backgroundPanel: "#111111",
  text: "#eeeeee",
  textMuted: "#999999",
  info: "#4da3ff",
  success: "#48c774",
  error: "#ff5c5c",
  warning: "#f5a742",
};
const theme = (): typeof THEME => THEME;
const frame = (): number => 0;

const destroyers: Array<() => void> = [];
afterEach(() => {
  for (const destroy of destroyers.splice(0)) destroy();
});

function status(
  phase: ReviewUiStatus["phase"],
  extra: Partial<ReviewUiStatus> = {},
): ReviewUiStatus {
  return {
    ...createUiStatus(request(), phase, {
      model: "fixture/reviewer",
      variant: "max",
      timeoutMs: 10_000,
    }),
    ...extra,
  };
}

/** A tree that draws no cell leaves the buffer unwritten, which captures as
 *  U+0A00. */
async function rows(render: () => unknown): Promise<string[]> {
  const view = await testRender(() => render() as Element, {
    width: 100,
    height: 16,
  });
  destroyers.push(() => view.renderer.destroy());
  await view.flush();
  return view
    .captureCharFrame()
    .split("\n")
    .map((row) => row.replaceAll("\u0a00", "").trim())
    .filter(Boolean);
}

describe("review result strip", () => {
  test.each([
    ["approved", {}, "✓ Review approved · bash · $ printf safe"],
    ["unknown", {}, "? Review status unavailable · bash · $ printf safe"],
    ["denied", {}, "✕ Review blocked · bash · $ printf safe"],
    [
      "denied",
      { escalationDisposition: "deny" },
      "✕ Review blocked (fail-closed) · bash · $ printf safe",
    ],
    [
      "denied",
      { escalationDisposition: "manual" },
      "✕ Review blocked · bash · $ printf safe",
    ],
  ] as const)("shows %s %o as one row", async (phase, extra, row) => {
    const shown = await rows(() =>
      ReviewResult({ theme, status: status(phase, extra) }),
    );
    expect(shown).toEqual([row]);
  });

  test("adds the reason on a second row, on one line", async () => {
    const shown = await rows(() =>
      ReviewResult({
        theme,
        status: status("approved", {
          action: "printf a\nprintf b",
          reason: "First line\r\nsecond\tline",
          decidedBy: "fixture/reviewer",
        }),
      }),
    );
    expect(shown).toEqual([
      "✓ Review approved · bash · printf a printf b",
      "reviewer — First line second line",
    ]);
  });

  test("shows the reason alone when no model decided", async () => {
    const shown = await rows(() =>
      ReviewResult({
        theme,
        status: status("denied", { reason: "Emergency brake: stop." }),
      }),
    );
    expect(shown).toEqual([
      "✕ Review blocked · bash · $ printf safe",
      "Emergency brake: stop.",
    ]);
  });

  test("credits the reasoning reviewer ahead of the reason after a hand-off", async () => {
    const shown = await rows(() =>
      ReviewResult({
        theme,
        status: status("approved", {
          model: "omniroute/auto/gpt-6-luna",
          reason: "Requested push.",
          handoff: {
            from: "opencode/jev-1.13-free",
            to: "omniroute/auto/gpt-6-luna",
            trigger: "jev-escalate",
          },
        }),
      }),
    );
    expect(shown).toEqual([
      "✓ Review approved · bash · $ printf safe",
      "gpt-6-luna after System One's escalation — Requested push.",
    ]);
  });

  test("credits the session's model in words", async () => {
    const shown = await rows(() =>
      ReviewResult({
        theme,
        status: status("approved", {
          decidedBy: "session",
          reason: "Read-only command.",
        }),
      }),
    );
    expect(shown).toEqual([
      "✓ Review approved · bash · $ printf safe",
      "the session's model — Read-only command.",
    ]);
  });
});

describe("review progress strip", () => {
  test("shows the model's last path segment, variant, permission and action without an actor", async () => {
    const shown = await rows(() =>
      ReviewProgress({
        theme,
        frame,
        status: status("reviewing", { model: "fixture/review\ner" }),
      }),
    );
    expect(shown).toHaveLength(2);
    expect(shown[0]).toStartWith(
      "◐ Reviewing this permission · review er · max",
    );
    expect(shown[0]).toMatch(/\d+\.\ds$/);
    expect(shown[1]).toBe("bash · $ printf safe");
  });

  test("names the actor on one line when there is one", async () => {
    const shown = await rows(() =>
      ReviewProgress({
        theme,
        frame,
        status: status("reviewing", { actorName: "build\ner" }),
      }),
    );
    expect(shown[1]).toBe("bash · $ printf safe · actor build er");
  });

  test("names the hand-off while the reasoning reviewer runs", async () => {
    const shown = await rows(() =>
      ReviewProgress({
        theme,
        frame,
        status: status("reviewing", {
          model: "omniroute/auto/gpt-6-luna",
          variant: "medium",
          handoff: {
            from: "opencode/jev-1.13-free",
            to: "omniroute/auto/gpt-6-luna",
            trigger: "jev-escalate",
          },
        }),
      }),
    );
    expect(shown[0]).toStartWith(
      "◐ Reviewing this permission · gpt-6-luna after System One's escalation · medium",
    );
  });

  test("names the session's model in words", async () => {
    const shown = await rows(() =>
      ReviewProgress({
        theme,
        frame,
        status: status("reviewing", { model: "session", variant: "default" }),
      }),
    );
    expect(shown[0]).toMatch(
      /^◐ Reviewing this permission · the session's model +\d/,
    );
  });
});

describe("review overlay", () => {
  test("shows the review details and names the actor when there is one", async () => {
    const shown = await rows(() =>
      ReviewOverlay({
        theme,
        frame,
        status: status("reviewing", { actorName: "builder" }),
      }),
    );
    expect(shown).toHaveLength(7);
    expect(shown[1]).toMatch(/^│ {2}◐ Reviewing this permission +\d+\.\ds$/);
    expect(shown[3]).toBe("│    bash $ printf safe · actor builder");
    expect(shown[5]).toMatch(
      /^│ {4}reviewer · reasoning max +No action needed$/,
    );
  });

  test("leaves the actor out when there is none", async () => {
    const shown = await rows(() =>
      ReviewOverlay({ theme, frame, status: status("reviewing") }),
    );
    expect(shown[3]).toBe("│    bash $ printf safe");
  });

  test("puts the hand-off on the model line", async () => {
    const shown = await rows(() =>
      ReviewOverlay({
        theme,
        frame,
        status: status("reviewing", {
          model: "omniroute/auto/gpt-6-luna",
          variant: "medium",
          handoff: {
            from: "opencode/jev-1.13-free",
            to: "omniroute/auto/gpt-6-luna",
            trigger: "jev-failure",
            failureKind: "timeout",
          },
        }),
      }),
    );
    expect(shown[5]).toMatch(
      /^│ {4}gpt-6-luna · reasoning medium · after System One failed \(timeout\) +No action needed$/,
    );
  });

  test("shows the session's model without a reasoning part", async () => {
    const shown = await rows(() =>
      ReviewOverlay({
        theme,
        frame,
        status: status("reviewing", { model: "session", variant: "default" }),
      }),
    );
    expect(shown[5]).toMatch(/^│ {4}the session's model +No action needed$/);
    expect(shown[5]).not.toContain("reasoning");
  });

  test("keeps the reasoning part for a real model with the default variant", async () => {
    const shown = await rows(() =>
      ReviewOverlay({
        theme,
        frame,
        status: status("reviewing", { variant: "default" }),
      }),
    );
    expect(shown[5]).toMatch(
      /^│ {4}reviewer · reasoning default +No action needed$/,
    );
  });
});

describe("config notice slot", () => {
  test("shows the line on one row, and nothing for a healthy config", async () => {
    expect(
      await rows(() =>
        ConfigNoticeSlot({
          theme,
          line: {
            text: "⚠ reviewer: 2 config warnings · first\nsecond",
            tone: "warning",
          },
        }),
      ),
    ).toEqual(["⚠ reviewer: 2 config warnings · first second"]);
    expect(
      await rows(() => ConfigNoticeSlot({ theme, line: undefined })),
    ).toEqual([]);
  });
});
