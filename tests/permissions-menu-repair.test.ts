import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolvePanelSettings } from "../src/modules/config/services/panel-settings.ts";
import { harness, options, type Script } from "./permissions-menu-harness.ts";

/** The menu over a real global file holding `raw`. */
async function onFile(
  raw: Record<string, unknown>,
  script: Script,
): Promise<{ t: ReturnType<typeof harness>; stored: unknown }> {
  const directory = mkdtempSync(join(tmpdir(), "menu-repair-"));
  const path = join(directory, "permission-reviewer.jsonc");
  try {
    writeFileSync(path, JSON.stringify(raw));
    const t = harness({ ...script, path });
    await t.run();
    return { t, stored: JSON.parse(readFileSync(path, "utf8")) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("a stored value the loader does not use", () => {
  const DEFAULT_MODEL = String(resolvePanelSettings({}).model);

  test("an invalid model is shown and choosing the default replaces it", async () => {
    const { t, stored } = await onFile(
      { model: "a/" },
      {
        panel: [resolvePanelSettings({})],
        selects: ["section:reviewer", "model"],
        prompts: [DEFAULT_MODEL],
      },
    );
    expect(options(t.selectCalls[1])).toContain(
      `Reviewer model  ${DEFAULT_MODEL} · file: "a/" (invalid)`,
    );
    expect(stored).toEqual({ model: DEFAULT_MODEL });
    expect(t.toasts[0]).toEqual({
      variant: "success",
      message: expect.stringContaining("Applies when OpenCode restarts"),
    });
    expect(options(t.selectCalls[2])).toContain(
      `Reviewer model  ${DEFAULT_MODEL}`,
    );
  });

  test("it is shown when the server does not answer too", async () => {
    const { t } = await onFile(
      { model: "a/" },
      { panel: [undefined], selects: ["section:reviewer"] },
    );
    expect(options(t.selectCalls[1])).toContain(
      'Reviewer model  "a/" (invalid) · running value unknown',
    );
  });

  test("choosing the model already stored still writes nothing", async () => {
    const { t, stored } = await onFile(
      {},
      {
        selects: ["section:reviewer", "model"],
        prompts: [DEFAULT_MODEL],
      },
    );
    expect(stored).toEqual({});
    expect(t.toasts[0]?.message).toContain("Nothing was changed");
  });

  test("a relative audit path can be removed", async () => {
    const { t, stored } = await onFile(
      { auditPath: "logs/a.jsonl", debug: true },
      {
        panel: [resolvePanelSettings({})],
        selects: ["section:audit", "auditPath", "unset"],
      },
    );
    expect(options(t.selectCalls[1])).toContain(
      'Audit file  not set · file: "logs/a.jsonl" (invalid)',
    );
    expect(stored).toEqual({ debug: true });
  });

  test("the confirmation for a new audit path names the invalid one", async () => {
    const { t } = await onFile(
      { auditPath: "logs/a.jsonl" },
      {
        selects: ["section:audit", "auditPath", "set"],
        prompts: ["/x/audit.jsonl"],
      },
    );
    expect(t.confirmCalls[0]?.message).toContain(
      'from "logs/a.jsonl" (invalid) to /x/audit.jsonl',
    );
  });

  test.each([{ model: "a/" }, "a/b"])(
    "an escalationReviewer of %j can be removed",
    async (escalationReviewer) => {
      const { stored } = await onFile(
        { escalationReviewer },
        {
          selects: ["section:reviewer", "escalationReviewerModel", "unset"],
          confirms: [true],
        },
      );
      expect(stored).toEqual({});
    },
  );

  test("an invalid allow strictness is shown and choosing the value it resolves to replaces it", async () => {
    const key = "reasoningReviewerAllowStrictness";
    const { t, stored } = await onFile(
      { [key]: "Strict" },
      {
        panel: [resolvePanelSettings({ [key]: "permissive" })],
        selects: ["section:reviewer", key, "strict"],
      },
    );
    expect(options(t.selectCalls[1])).toContain(
      'Reasoning reviewer allow strictness  permissive · file: "Strict" (invalid)',
    );
    expect(stored).toEqual({ [key]: "strict" });
  });

  test("an invalid System One escalation is shown and choosing its fallback replaces it", async () => {
    const key = "systemOneEscalation";
    const { t, stored } = await onFile(
      { [key]: "Standard" },
      {
        panel: [resolvePanelSettings({ [key]: "reasoning-first" })],
        selects: ["section:reviewer", key, "standard"],
      },
    );
    expect(options(t.selectCalls[1])).toContain(
      'System One escalation  reasoning-first · file: "Standard" (invalid)',
    );
    expect(stored).toEqual({ [key]: "standard" });
  });

  test("choosing a valid stored enum value again still writes nothing", async () => {
    const key = "reasoningReviewerAllowStrictness";
    const raw = { [key]: "permissive" };
    const { t, stored } = await onFile(raw, {
      panel: [resolvePanelSettings(raw)],
      selects: ["section:reviewer", key, "permissive"],
    });
    expect(stored).toEqual(raw);
    expect(t.toasts[0]?.message).toContain(
      "Reasoning reviewer allow strictness is already permissive. Nothing was changed.",
    );
  });

  test("choosing a looser value over an invalid one still asks first", async () => {
    const key = "reasoningReviewerAllowStrictness";
    const { t, stored } = await onFile(
      { [key]: "Strict" },
      {
        panel: [resolvePanelSettings({ [key]: "permissive" })],
        selects: ["section:reviewer", key, "balanced"],
        confirms: [true],
      },
    );
    expect(t.confirmCalls[0]?.message).toContain(
      'Reasoning reviewer allow strictness would change from "Strict" (invalid) to balanced.',
    );
    expect(stored).toEqual({ [key]: "balanced" });
  });
});
