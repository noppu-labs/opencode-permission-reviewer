import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import {
  harness,
  options,
  pickRowIn,
  prompted,
  withDefaults,
} from "./permissions-menu-harness.ts";

const FLOOR =
  "reviewBudgetMs 70000 leaves less than 15000 ms after timeoutMs; hand-offs to the reasoning reviewer will escalate to you instead";

describe("the timing section", () => {
  test("lists the loader's timeout and an unset budget", async () => {
    const t = harness({
      ...withDefaults(),
      selects: ["section:timing", undefined],
    });
    await t.run();
    expect(options(t.selectCalls[1])).toEqual([
      "Review timeout  120000",
      "Review budget  not set",
    ]);
  });

  test("a timeout below the loader's floor is refused with the bounds", async () => {
    const t = prompted("timing", "timeoutMs", "3000", withDefaults());
    await t.run();
    expect(t.panelWrites).toEqual([]);
    expect(t.toasts[0]?.message).toContain("5000");
  });

  test("an empty prompt is refused and nothing is written", async () => {
    const t = prompted("timing", "reviewBudgetMs", "", withDefaults());
    await t.run();
    expect(t.panelWrites).toEqual([]);
    expect(t.toasts[0]?.variant).toBe("warning");
  });

  test("a warning the edit adds is shown with the text, and accepting writes", async () => {
    const t = prompted("timing", "reviewBudgetMs", "70000", {
      ...withDefaults(),
      warnings: [FLOOR],
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls).toHaveLength(1);
    expect(t.confirmCalls[0]?.message).toContain("15000");
    expect(t.confirmCalls[0]?.message).toContain("Save anyway?");
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "reviewBudgetMs", value: 70000 },
    ]);
  });

  test("declining the warning writes nothing", async () => {
    const t = prompted("timing", "reviewBudgetMs", "70000", {
      ...withDefaults(),
      warnings: [FLOOR],
      confirms: [false],
    });
    await t.run();
    expect(t.confirmCalls).toHaveLength(1);
    expect(t.panelWrites).toEqual([]);
  });

  test("the timeout asks about the floor warning too", async () => {
    const t = prompted("timing", "timeoutMs", "100000", {
      ...withDefaults(),
      warnings: [FLOOR],
      confirms: [false],
    });
    await t.run();
    expect(t.confirmCalls).toHaveLength(1);
    expect(t.previews).toEqual([
      { kind: "set", key: "timeoutMs", value: 100000 },
    ]);
    expect(t.panelWrites).toEqual([]);
  });

  test("a preview that fails does not stop the save", async () => {
    const t = prompted("timing", "reviewBudgetMs", "300000", {
      ...withDefaults(),
      panelPreview: { ok: false, message: "could not preview" },
    });
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toHaveLength(1);
  });

  test("an edit that adds no warning asks nothing", async () => {
    const t = prompted("timing", "reviewBudgetMs", "300000", withDefaults());
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toHaveLength(1);
  });

  test("a set budget offers Change or Use the default, and the default writes an unset", async () => {
    const t = harness({
      ...withDefaults({ reviewBudgetMs: 300000 }),
      selects: ["section:timing", "reviewBudgetMs", "unset"],
    });
    await t.run();
    expect(options(t.selectCalls[2])).toEqual(["Change…", "Use the default"]);
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toEqual([{ kind: "unset", key: "reviewBudgetMs" }]);
    expect(t.previews).toEqual([]);
  });
});

describe("the audit and debug section", () => {
  test("lists its rows with the loader's defaults", async () => {
    const t = harness({
      ...withDefaults(),
      selects: ["section:audit", undefined],
    });
    await t.run();
    expect(options(t.selectCalls[1])).toEqual([
      "Audit  on",
      "Audit file  not set",
      "Ask decisions  on",
      "Keep review sessions  off",
      "Debug logging  off",
    ]);
  });

  test("audit off asks first and says decisions are no longer recorded", async () => {
    const t = pickRowIn("audit", "audit", "off", {
      ...withDefaults(),
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain("no longer be recorded");
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "audit", value: false },
    ]);
  });

  test("declining audit off writes nothing", async () => {
    const t = pickRowIn("audit", "audit", "off", {
      ...withDefaults(),
      confirms: [false],
    });
    await t.run();
    expect(t.panelWrites).toEqual([]);
  });

  test("audit on writes without asking", async () => {
    const t = pickRowIn("audit", "audit", "on", withDefaults({ audit: false }));
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toEqual([{ kind: "set", key: "audit", value: true }]);
  });

  for (const [key, from, to] of [
    ["askDecisions", true, false],
    ["retainReviewSessions", false, true],
    ["debug", false, true],
  ] as const) {
    test(`${key} toggles through an on or off select without asking`, async () => {
      const t = pickRowIn("audit", key, to ? "on" : "off", {
        ...withDefaults({ [key]: from }),
      });
      await t.run();
      expect(t.confirmCalls).toEqual([]);
      expect(t.panelWrites).toEqual([{ kind: "set", key, value: to }]);
    });
  }

  test("an audit path asks first and names the new location", async () => {
    const t = prompted("audit", "auditPath", "/var/log/pr/audit.jsonl", {
      ...withDefaults(),
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain(
      "Audit records will go to /var/log/pr/audit.jsonl; the current file stops receiving them.",
    );
    expect(t.panelWrites).toEqual([
      { kind: "set", key: "auditPath", value: "/var/log/pr/audit.jsonl" },
    ]);
  });

  test("declining an audit path writes nothing", async () => {
    const t = prompted("audit", "auditPath", "/var/log/pr/audit.jsonl", {
      ...withDefaults(),
      confirms: [false],
    });
    await t.run();
    expect(t.panelWrites).toEqual([]);
  });

  test("removing the audit path asks first and writes an unset", async () => {
    const t = harness({
      ...withDefaults({ auditPath: "/var/log/pr/audit.jsonl" }),
      selects: ["section:audit", "auditPath", "unset"],
      confirms: [true],
    });
    await t.run();
    expect(options(t.selectCalls[2])).toEqual([
      "Change…",
      "Use the default location",
    ]);
    expect(t.confirmCalls[0]?.message).toContain("the default location");
    expect(t.panelWrites).toEqual([{ kind: "unset", key: "auditPath" }]);
  });

  test("an audit path of only whitespace is refused", async () => {
    const t = prompted("audit", "auditPath", "   ", withDefaults());
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toEqual([]);
    expect(t.toasts[0]?.variant).toBe("warning");
  });

  test("choosing the default location when none is set says so and writes nothing", async () => {
    const t = harness({
      ...withDefaults(),
      selects: ["section:audit", "auditPath", "unset"],
    });
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toEqual([]);
  });

  test("a relative path is refused and nothing is asked or written", async () => {
    const t = prompted("audit", "auditPath", "audit.jsonl", withDefaults());
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.panelWrites).toEqual([]);
    expect(t.toasts[0]?.message).toContain("absolute");
  });

  for (const [name, path] of [
    ["a device", "/dev/null"],
    ["a directory", tmpdir()],
  ] as const) {
    test(`${name} is refused before any confirmation and nothing is written`, async () => {
      const t = prompted("audit", "auditPath", path, withDefaults());
      await t.run();
      expect(t.confirmCalls).toEqual([]);
      expect(t.panelWrites).toEqual([]);
      expect(t.toasts[0]?.message).toContain("not a regular file");
    });
  }
});
