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
  const SHOWN_MODEL = `${DEFAULT_MODEL} (follows your session)`;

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
      `Reviewer model  no model · file: "a/" (invalid)`,
    );
    expect(options(t.selectCalls[1])).toContain(
      `Reasoning variant  ${resolvePanelSettings({}).variant}`,
    );
    expect(stored).toEqual({ model: DEFAULT_MODEL });
    expect(t.toasts[0]).toEqual({
      variant: "success",
      message: expect.stringContaining("Applies when OpenCode restarts"),
    });
    expect(options(t.selectCalls[2])).toContain(
      `Reviewer model  ${SHOWN_MODEL}`,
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

  function choiceCase(
    name: string,
    section: string,
    key: string,
    stored: string,
    choice: string,
    running: Panel | undefined,
    rest: Partial<ChoiceCase> = {},
  ): ChoiceCase {
    return {
      name,
      section,
      key,
      raw: { [key]: stored },
      panel: [running],
      choice,
      expectedStored: { [key]: choice },
      ...rest,
    };
  }

  const OLDER_CASES: readonly ChoiceCase[] = [
    choiceCase(
      "an invalid allow strictness is shown and choosing the value it resolves to replaces it",
      "reviewer",
      "reasoningReviewerAllowStrictness",
      "Strict",
      "strict",
      PERMISSIVE,
      {
        expectedRow:
          'Reasoning reviewer allow strictness  permissive · file: "Strict" (invalid)',
      },
    ),
    choiceCase(
      "an invalid System One escalation is shown and choosing its fallback replaces it",
      "reviewer",
      "systemOneEscalation",
      "Standard",
      "standard",
      resolvePanelSettings({ systemOneEscalation: "reasoning-first" }),
      {
        expectedRow:
          'System One escalation  reasoning-first · file: "Standard" (invalid)',
      },
    ),
    choiceCase(
      "choosing a valid stored enum value again still writes nothing",
      "reviewer",
      "reasoningReviewerAllowStrictness",
      "permissive",
      "permissive",
      PERMISSIVE,
      {
        expectedToast:
          "Reasoning reviewer allow strictness is already permissive. Nothing was changed.",
      },
    ),
    choiceCase(
      "choosing a looser value over an invalid one still asks first",
      "reviewer",
      "reasoningReviewerAllowStrictness",
      "Strict",
      "balanced",
      PERMISSIVE,
      {
        confirms: [true],
        expectedConfirm:
          'Reasoning reviewer allow strictness would change from "Strict" (invalid) to balanced. More of the reasoning reviewer\'s allows will then stand',
      },
    ),
  ];

  const ASKING: readonly (readonly [
    key: string,
    label: string,
    stored: string,
    choice: string,
    running: Panel | undefined,
    runningName: string,
    sentence: string,
  ])[] = [
    [
      "enforcementMode",
      "Enforcement mode",
      "Enforce",
      "observe",
      ENFORCE,
      "enforce running",
      "Observe mode audits policy decisions but never enforces policy rules or actor gates.",
    ],
    [
      "enforcementMode",
      "Enforcement mode",
      "Enforce",
      "observe",
      undefined,
      "no answer",
      "Observe mode audits",
    ],
    [
      "escalationMode",
      "Escalation mode",
      "DENY",
      "manual",
      DENY,
      "deny running",
      "Escalations will wait for you instead of being denied",
    ],
    [
      "escalationMode",
      "Escalation mode",
      "DENY",
      "manual",
      undefined,
      "no answer",
      "Escalations will wait",
    ],
  ];

  const ASKING_CASES = ASKING.flatMap(
    ([key, label, stored, choice, running, runningName, sentence]) =>
      [false, true].map((confirmed) =>
        choiceCase(
          `${key} ${stored} to ${choice} with ${runningName} asks and ${confirmed ? "confirming writes" : "declining keeps it"}`,
          "safety",
          key,
          stored,
          choice,
          running,
          {
            confirms: [confirmed],
            expectedConfirm: `${label} would change from "${stored}" (invalid) to ${choice}. ${sentence}`,
            expectedStored: { [key]: confirmed ? choice : stored },
          },
        ),
      ),
  );

  const SILENT: readonly (readonly [
    key: string,
    stored: string,
    choice: string,
    section: string,
    noun: string,
  ])[] = [
    ["enforcementMode", "Enforce", "enforce", "safety", "enforcement"],
    ["escalationMode", "DENY", "deny", "safety", "escalation"],
    [
      "reasoningReviewerAllowStrictness",
      "Strict",
      "strict",
      "reviewer",
      "allow strictness",
    ],
  ];

  const SILENT_CASES = SILENT.map(([key, stored, choice, section, noun]) =>
    choiceCase(
      `the strict ${noun} choice asks nothing and writes with no answer`,
      section,
      key,
      stored,
      choice,
      undefined,
    ),
  );

  const OBSERVE_CASE = choiceCase(
    "observe running and Enforce stored choosing observe asks nothing and writes",
    "safety",
    "enforcementMode",
    "Enforce",
    "observe",
    OBSERVE,
  );

  const CHOICES: readonly ChoiceCase[] = [
    ...OLDER_CASES,
    ...ASKING_CASES,
    ...SILENT_CASES,
    OBSERVE_CASE,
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
