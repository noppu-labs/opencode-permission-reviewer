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

  type Panel = ReturnType<typeof resolvePanelSettings>;
  interface ChoiceCase {
    readonly name: string;
    readonly section: string;
    readonly key: string;
    readonly raw: Record<string, unknown>;
    readonly panel?: Array<Panel | undefined>;
    readonly choice: string;
    readonly confirms?: boolean[];
    readonly expectedRow?: string;
    readonly expectedConfirm?: string;
    readonly expectedToast?: string;
    readonly expectedStored: Record<string, unknown>;
  }

  async function choose(
    raw: Record<string, unknown>,
    section: string,
    key: string,
    choice: string,
    more: Script,
  ): Promise<Awaited<ReturnType<typeof onFile>>> {
    return onFile(raw, {
      ...more,
      selects: [`section:${section}`, key, choice],
    });
  }

  const ENFORCE = resolvePanelSettings({ enforcementMode: "enforce" });
  const DENY = resolvePanelSettings({ escalationMode: "deny" });
  const OBSERVE = resolvePanelSettings({ enforcementMode: "observe" });
  const PERMISSIVE = resolvePanelSettings({
    reasoningReviewerAllowStrictness: "permissive",
  });

  const CHOICES: readonly ChoiceCase[] = [
    {
      name: "an invalid allow strictness is shown and choosing the value it resolves to replaces it",
      section: "reviewer",
      key: "reasoningReviewerAllowStrictness",
      raw: { reasoningReviewerAllowStrictness: "Strict" },
      panel: [PERMISSIVE],
      choice: "strict",
      expectedRow:
        'Reasoning reviewer allow strictness  permissive · file: "Strict" (invalid)',
      expectedStored: { reasoningReviewerAllowStrictness: "strict" },
    },
    {
      name: "an invalid System One escalation is shown and choosing its fallback replaces it",
      section: "reviewer",
      key: "systemOneEscalation",
      raw: { systemOneEscalation: "Standard" },
      panel: [resolvePanelSettings({ systemOneEscalation: "reasoning-first" })],
      choice: "standard",
      expectedRow:
        'System One escalation  reasoning-first · file: "Standard" (invalid)',
      expectedStored: { systemOneEscalation: "standard" },
    },
    {
      name: "choosing a valid stored enum value again still writes nothing",
      section: "reviewer",
      key: "reasoningReviewerAllowStrictness",
      raw: { reasoningReviewerAllowStrictness: "permissive" },
      panel: [PERMISSIVE],
      choice: "permissive",
      expectedToast:
        "Reasoning reviewer allow strictness is already permissive. Nothing was changed.",
      expectedStored: { reasoningReviewerAllowStrictness: "permissive" },
    },
    {
      name: "choosing a looser value over an invalid one still asks first",
      section: "reviewer",
      key: "reasoningReviewerAllowStrictness",
      raw: { reasoningReviewerAllowStrictness: "Strict" },
      panel: [PERMISSIVE],
      choice: "balanced",
      confirms: [true],
      expectedConfirm:
        'Reasoning reviewer allow strictness would change from "Strict" (invalid) to balanced. More of the reasoning reviewer\'s allows will then stand',
      expectedStored: { reasoningReviewerAllowStrictness: "balanced" },
    },
    {
      name: "enforcementMode Enforce to observe with enforce running asks and declining keeps it",
      section: "safety",
      key: "enforcementMode",
      raw: { enforcementMode: "Enforce" },
      panel: [ENFORCE],
      choice: "observe",
      confirms: [false],
      expectedConfirm:
        'Enforcement mode would change from "Enforce" (invalid) to observe. Observe mode audits policy decisions but never enforces policy rules or actor gates.',
      expectedStored: { enforcementMode: "Enforce" },
    },
    {
      name: "enforcementMode Enforce to observe with enforce running asks and confirming writes",
      section: "safety",
      key: "enforcementMode",
      raw: { enforcementMode: "Enforce" },
      panel: [ENFORCE],
      choice: "observe",
      confirms: [true],
      expectedConfirm:
        'Enforcement mode would change from "Enforce" (invalid) to observe. Observe mode audits policy decisions but never enforces policy rules or actor gates.',
      expectedStored: { enforcementMode: "observe" },
    },
    {
      name: "escalationMode DENY to manual with deny running asks and declining keeps it",
      section: "safety",
      key: "escalationMode",
      raw: { escalationMode: "DENY" },
      panel: [DENY],
      choice: "manual",
      confirms: [false],
      expectedConfirm:
        'Escalation mode would change from "DENY" (invalid) to manual. Escalations will wait for you instead of being denied',
      expectedStored: { escalationMode: "DENY" },
    },
    {
      name: "escalationMode DENY to manual with deny running asks and confirming writes",
      section: "safety",
      key: "escalationMode",
      raw: { escalationMode: "DENY" },
      panel: [DENY],
      choice: "manual",
      confirms: [true],
      expectedConfirm:
        'Escalation mode would change from "DENY" (invalid) to manual. Escalations will wait for you instead of being denied',
      expectedStored: { escalationMode: "manual" },
    },
    {
      name: "enforcementMode Enforce to observe with no answer asks and declining keeps it",
      section: "safety",
      key: "enforcementMode",
      raw: { enforcementMode: "Enforce" },
      panel: [undefined],
      choice: "observe",
      confirms: [false],
      expectedConfirm:
        'Enforcement mode would change from "Enforce" (invalid) to observe. Observe mode audits',
      expectedStored: { enforcementMode: "Enforce" },
    },
    {
      name: "enforcementMode Enforce to observe with no answer asks and confirming writes",
      section: "safety",
      key: "enforcementMode",
      raw: { enforcementMode: "Enforce" },
      panel: [undefined],
      choice: "observe",
      confirms: [true],
      expectedConfirm:
        'Enforcement mode would change from "Enforce" (invalid) to observe. Observe mode audits',
      expectedStored: { enforcementMode: "observe" },
    },
    {
      name: "escalationMode DENY to manual with no answer asks and declining keeps it",
      section: "safety",
      key: "escalationMode",
      raw: { escalationMode: "DENY" },
      panel: [undefined],
      choice: "manual",
      confirms: [false],
      expectedConfirm:
        'Escalation mode would change from "DENY" (invalid) to manual. Escalations will wait',
      expectedStored: { escalationMode: "DENY" },
    },
    {
      name: "escalationMode DENY to manual with no answer asks and confirming writes",
      section: "safety",
      key: "escalationMode",
      raw: { escalationMode: "DENY" },
      panel: [undefined],
      choice: "manual",
      confirms: [true],
      expectedConfirm:
        'Escalation mode would change from "DENY" (invalid) to manual. Escalations will wait',
      expectedStored: { escalationMode: "manual" },
    },
    {
      name: "the strict enforcement choice asks nothing and writes with no answer",
      section: "safety",
      key: "enforcementMode",
      raw: { enforcementMode: "Enforce" },
      panel: [undefined],
      choice: "enforce",
      expectedStored: { enforcementMode: "enforce" },
    },
    {
      name: "the strict escalation choice asks nothing and writes with no answer",
      section: "safety",
      key: "escalationMode",
      raw: { escalationMode: "DENY" },
      panel: [undefined],
      choice: "deny",
      expectedStored: { escalationMode: "deny" },
    },
    {
      name: "the strict allow strictness choice asks nothing and writes with no answer",
      section: "reviewer",
      key: "reasoningReviewerAllowStrictness",
      raw: { reasoningReviewerAllowStrictness: "Strict" },
      panel: [undefined],
      choice: "strict",
      expectedStored: { reasoningReviewerAllowStrictness: "strict" },
    },
    {
      name: "observe running and Enforce stored choosing observe asks nothing and writes",
      section: "safety",
      key: "enforcementMode",
      raw: { enforcementMode: "Enforce" },
      panel: [OBSERVE],
      choice: "observe",
      expectedStored: { enforcementMode: "observe" },
    },
  ];

  test.each(CHOICES)("$name", async (row) => {
    const { t, stored } = await choose(
      row.raw,
      row.section,
      row.key,
      row.choice,
      {
        ...(row.panel === undefined ? {} : { panel: row.panel }),
        ...(row.confirms === undefined ? {} : { confirms: row.confirms }),
      },
    );
    if (row.expectedRow !== undefined)
      expect(options(t.selectCalls[1])).toContain(row.expectedRow);
    if (row.expectedConfirm !== undefined) {
      expect(t.confirmCalls).toHaveLength(1);
      expect(t.confirmCalls[0]?.message).toContain(row.expectedConfirm);
    } else {
      expect(t.confirmCalls).toEqual([]);
    }
    if (row.expectedToast !== undefined)
      expect(t.toasts[0]?.message).toContain(row.expectedToast);
    expect(stored).toEqual(row.expectedStored);
  });
});
