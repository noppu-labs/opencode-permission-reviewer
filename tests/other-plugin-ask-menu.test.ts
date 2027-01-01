import { describe, expect, test } from "bun:test";
import type { Strictness } from "../src/kernel/reviewer-config.ts";
import { looseningOf } from "../src/modules/config/services/panel-loosening.ts";
import {
  harness,
  options,
  pickRowIn,
  withDefaults,
} from "./permissions-menu-harness.ts";

const COPY =
  "The reviewer will then decide more questions on which another plugin left a message, instead of you. With permissive, you need not have clearly asked for the action.";

describe("the other plugin ask strictness setting", () => {
  test("the row hint names another plugin's message", async () => {
    const t = harness({ selects: ["section:safety", undefined] });
    await t.run();
    expect(t.selectCalls[1]?.options[3]).toMatchObject({
      title: "Other plugins' questions  balanced",
      description: "when another plugin left a message",
    });
  });

  test.each<readonly [Strictness, Strictness, string | undefined]>([
    ["strict", "balanced", COPY],
    ["strict", "permissive", COPY],
    ["balanced", "permissive", COPY],
    ["balanced", "strict", undefined],
    ["permissive", "strict", undefined],
    ["permissive", "balanced", undefined],
    ["strict", "strict", undefined],
  ])("other plugin ask %s to %s asks: %p", (from, to, expected) => {
    expect(
      looseningOf(
        { kind: "set", key: "otherPluginAskStrictness", value: to },
        { otherPluginAskStrictness: from },
      ),
    ).toBe(expected);
  });

  test("a confirmed looser value is written", async () => {
    const t = pickRowIn("safety", "otherPluginAskStrictness", "balanced", {
      ...withDefaults({ otherPluginAskStrictness: "strict" }),
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain(COPY);
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "otherPluginAskStrictness", value: "balanced" },
    ]);
  });

  test("a declined looser value writes nothing", async () => {
    const t = pickRowIn("safety", "otherPluginAskStrictness", "balanced", {
      ...withDefaults({ otherPluginAskStrictness: "strict" }),
      confirms: [false],
    });
    await t.run();
    expect(t.panelWrites).toEqual([]);
  });

  test("a stricter value is written at once", async () => {
    const t = pickRowIn("safety", "otherPluginAskStrictness", "strict", {
      ...withDefaults({ otherPluginAskStrictness: "balanced" }),
    });
    await t.run();
    expect(options(t.selectCalls[2])).toEqual([
      "strict",
      "balanced",
      "permissive",
    ]);
    expect(t.confirmCalls).toHaveLength(0);
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "otherPluginAskStrictness", value: "strict" },
    ]);
  });
});
