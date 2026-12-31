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
  "The reviewer will then decide more requests that change or write to a session, or set up or start an automation, instead of you. With permissive, you need not have clearly asked for them.";

describe("the session steering strictness setting", () => {
  test("the row hint names automations", async () => {
    const t = harness({ selects: ["section:safety", undefined] });
    await t.run();
    expect(t.selectCalls[1]?.options[2]).toMatchObject({
      title: "Session changes  balanced",
      description: "when an agent changes a session or automation",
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
  ])("session changes %s to %s asks: %p", (from, to, expected) => {
    expect(
      looseningOf(
        { kind: "set", key: "sessionSteeringStrictness", value: to },
        { sessionSteeringStrictness: from },
      ),
    ).toBe(expected);
  });

  test("a confirmed looser value is written", async () => {
    const t = pickRowIn("safety", "sessionSteeringStrictness", "balanced", {
      ...withDefaults({ sessionSteeringStrictness: "strict" }),
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain(COPY);
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "sessionSteeringStrictness", value: "balanced" },
    ]);
  });

  test("a declined looser value writes nothing", async () => {
    const t = pickRowIn("safety", "sessionSteeringStrictness", "balanced", {
      ...withDefaults({ sessionSteeringStrictness: "strict" }),
      confirms: [false],
    });
    await t.run();
    expect(t.panelWrites).toEqual([]);
  });

  test("a stricter value is written at once", async () => {
    const t = pickRowIn("safety", "sessionSteeringStrictness", "strict", {
      ...withDefaults({ sessionSteeringStrictness: "balanced" }),
    });
    await t.run();
    expect(options(t.selectCalls[2])).toEqual([
      "strict",
      "balanced",
      "permissive",
    ]);
    expect(t.confirmCalls).toHaveLength(0);
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "sessionSteeringStrictness", value: "strict" },
    ]);
  });
});
