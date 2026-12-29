import { describe, expect, test } from "bun:test";
import {
  type KeySpec,
  PANEL_KEYS,
  type PanelKey,
} from "../src/modules/config/models/panel-keys.ts";
import {
  type Provider,
  providerOptions,
} from "../src/ui/permissions-menu-provider-rows.ts";
import { SECTIONS } from "../src/ui/permissions-menu-section-list.ts";
import type { RowSpec, Section } from "../src/ui/permissions-menu-sections.ts";
import {
  harness,
  pickRowIn,
  prompted,
  withDefaults,
} from "./permissions-menu-harness.ts";

// OpenCode 2.0.22 and 2.2.5 leave 77 cells in a row and 49 in a choice dialog.
const ROW_WIDTH = 77;
const CHOICE_WIDTH = 49;
const TEXT_VALUE_LENGTH = 25;
const THRESHOLD_VALUE_LENGTH = 4;
const UNSET = "not set";
const TYPED_KINDS = new Set(["text", "int", "number"]);
const sections: readonly Section[] = SECTIONS;

function longestValue(key: PanelKey): number {
  const keySpec: KeySpec = PANEL_KEYS[key];
  const length =
    keySpec.kind === "enum"
      ? Math.max(...keySpec.options.map((option) => option.length))
      : keySpec.kind === "bool"
        ? "off".length
        : keySpec.kind === "int"
          ? String(keySpec.max).length
          : keySpec.kind === "number"
            ? THRESHOLD_VALUE_LENGTH
            : TEXT_VALUE_LENGTH;
  return keySpec.optional === true ? Math.max(length, UNSET.length) : length;
}

function choiceKeys(key: PanelKey): readonly string[] {
  const keySpec: KeySpec = PANEL_KEYS[key];
  if (keySpec.kind === "enum") return keySpec.options;
  if (keySpec.kind === "bool") return ["on", "off"];
  return [];
}

function providerWidthProblems(
  options: ReturnType<typeof providerOptions>,
): Array<{ title: string; width: number }> {
  const problems: Array<{ title: string; width: number }> = [];
  for (const option of options) {
    if (option.value === "remove" || option.value === "invalid") continue;
    expect(option.description).toBeDefined();
    const width = option.title.length + 1 + (option.description?.length ?? 0);
    if (width > ROW_WIDTH) problems.push({ title: option.title, width });
  }
  return problems;
}

interface ChoiceReport {
  wrongKeys: Array<{ key: string; expected: string[]; actual: string[] }>;
  missing: string[];
  tooWide: Array<{ key: string; choice: string; width: number }>;
}

function choiceProblems(row: RowSpec): ChoiceReport {
  const expected = choiceKeys(row.key);
  if (expected.length === 0) return { wrongKeys: [], missing: [], tooWide: [] };
  const choices = row.choices ?? {};
  const actual = Object.keys(choices).sort();
  const wrongKeys =
    JSON.stringify(actual) === JSON.stringify([...expected].sort())
      ? []
      : [{ key: row.key, expected: [...expected], actual }];
  const missing: string[] = [];
  const tooWide: Array<{ key: string; choice: string; width: number }> = [];
  for (const choice of expected) {
    const description = Object.entries(choices).find(
      ([name]) => name === choice,
    )?.[1];
    if (typeof description !== "string") {
      missing.push(`${row.key}: ${choice}`);
      continue;
    }
    const width = choice.length + 1 + description.length;
    if (width > CHOICE_WIDTH) tooWide.push({ key: row.key, choice, width });
  }
  return { wrongKeys, missing, tooWide };
}

describe("row widths", () => {
  test("every settings row fits a large dialog when running matches the file", () => {
    const tooWide: Array<{ key: string; width: number }> = [];
    for (const section of sections) {
      for (const row of section.rows) {
        expect(row.hint).toBeDefined();
        const width =
          row.label.length +
          2 +
          longestValue(row.key) +
          1 +
          (row.hint?.length ?? 0);
        if (width > ROW_WIDTH) tooWide.push({ key: row.key, width });
      }
    }
    expect(tooWide).toEqual([]);
  });

  test("every provider row fits a large dialog when running matches the file", () => {
    const total = "x".repeat(TEXT_VALUE_LENGTH);
    const set: Provider = {
      providerID: total,
      baseURL: total,
      apiKeyEnv: total,
      modelIDs: [total],
    };
    const lists = [
      providerOptions(undefined, undefined, {}),
      providerOptions(set, undefined, { systemOneProvider: set }),
    ];
    const tooWide = lists.flatMap(providerWidthProblems);
    expect(tooWide).toEqual([]);
  });

  test("the API key variable row fits 70 cells with no provider set", () => {
    const narrowRowWidth = 70;
    const row = providerOptions(undefined, undefined, {}).find(
      (option) => option.value === "apiKeyEnv",
    );
    expect(row?.title).toBe("API key variable  from OpenCode provider config");
    const width =
      (row?.title.length ?? 0) + 1 + (row?.description?.length ?? 0);
    expect(width).toBeLessThanOrEqual(narrowRowWidth);
  });
});

describe("choice widths and coverage", () => {
  test("every on/off and enum row describes exactly its choices and they fit", () => {
    const reports = sections.flatMap((section) =>
      section.rows.map(choiceProblems),
    );
    expect(reports.flatMap((report) => report.wrongKeys)).toEqual([]);
    expect(reports.flatMap((report) => report.missing)).toEqual([]);
    expect(reports.flatMap((report) => report.tooWide)).toEqual([]);
  });

  test("every typed row has a detail", () => {
    const missing: string[] = [];
    for (const section of sections) {
      for (const row of section.rows) {
        if (!TYPED_KINDS.has(PANEL_KEYS[row.key].kind)) continue;
        if (row.detail === undefined || row.detail.trim() === "")
          missing.push(row.key);
      }
    }
    expect(missing).toEqual([]);
  });

  test("the plain HTTP choices fit and describe each option", async () => {
    const t = harness({
      ...withDefaults({ systemOneProvider: { providerID: "acme" } }),
      selects: ["section:providers", "allowInsecureHTTP", undefined],
    });
    await t.run();
    const call = t.selectCalls.find((x) => x.title === "Allow plain HTTP");
    expect(call?.options).toEqual([
      {
        title: "on",
        value: "on",
        description: "plain http to a remote host",
      },
      {
        title: "off",
        value: "off",
        description: "https or localhost only",
      },
    ]);
    for (const option of call?.options ?? []) {
      const width = option.title.length + 1 + (option.description?.length ?? 0);
      expect(width).toBeLessThanOrEqual(CHOICE_WIDTH);
    }
  });
});

describe("dialogs show the full descriptions", () => {
  test("an input dialog shows the row's full detail", async () => {
    for (const section of sections) {
      for (const row of section.rows) {
        if (!TYPED_KINDS.has(PANEL_KEYS[row.key].kind)) continue;
        const t = prompted(section.id, row.key, undefined, withDefaults());
        await t.run();
        expect(t.promptCalls[0]).toMatchObject({
          title: row.label,
          description: row.detail,
        });
      }
    }
  });

  test("the timeout prompt shows its full text with the range", async () => {
    const t = prompted("timing", "timeoutMs", undefined, withDefaults());
    await t.run();
    expect(t.promptCalls[0]).toMatchObject({
      title: "Review timeout",
      description:
        "how long one reviewer call may take, in ms (5000 to 600000); a longer wait holds the agent",
    });
  });

  test("an enum choice dialog shows a description for each option", async () => {
    const t = harness({
      ...withDefaults({ enforcementMode: "observe" }),
      selects: ["section:safety", "enforcementMode", undefined],
    });
    await t.run();
    expect(t.selectCalls[2]?.options).toEqual([
      {
        title: "observe",
        value: "observe",
        description: "only audits policy rules and actor gates",
      },
      {
        title: "enforce",
        value: "enforce",
        description: "applies policy rules and actor gates",
      },
    ]);
  });

  test("a bool choice dialog shows a description for each option", async () => {
    const t = harness({
      ...withDefaults({ audit: true }),
      selects: ["section:audit", "audit", undefined],
    });
    await t.run();
    expect(t.selectCalls[2]?.options).toEqual([
      {
        title: "on",
        value: "on",
        description: "record every review decision",
      },
      { title: "off", value: "off", description: "keep no record" },
    ]);
  });

  test("an option table without choices leaves the description key out", async () => {
    const t = harness({ selects: ["protectedConfig", undefined] });
    await t.run();
    expect(t.selectCalls[1]?.options).toEqual([
      { title: "on", value: "on" },
      { title: "off", value: "off" },
    ]);
  });
});

describe("dialog sizes", () => {
  test("the main menu does not set a size", async () => {
    const t = harness({ selects: [undefined] });
    await t.run();
    expect(t.setCalls).toEqual([]);
  });

  test("the trusted hosts list does not set a size", async () => {
    const t = harness({ selects: ["hosts", undefined] });
    await t.run();
    expect(t.setCalls).toEqual([]);
  });

  test("a choice outside a section does not set a size", async () => {
    const t = harness({ selects: ["protectedConfig", undefined] });
    await t.run();
    expect(t.setCalls).toEqual([]);
  });

  test("a section sets large right after its select", async () => {
    const t = harness({ selects: ["section:safety", undefined] });
    await t.run();
    expect(t.setCalls).toEqual([
      { options: { size: "large" }, afterSelect: true },
    ]);
  });

  test("the provider list sets large right after its select", async () => {
    const t = harness({ selects: ["section:providers", undefined] });
    await t.run();
    expect(t.setCalls).toEqual([
      { options: { size: "large" }, afterSelect: true },
    ]);
  });

  test("a choice dialog inside a section does not set a size", async () => {
    const t = pickRowIn("safety", "enforcementMode", "observe", {
      ...withDefaults({ enforcementMode: "enforce" }),
      confirms: [true],
    });
    await t.run();
    expect(t.setCalls).toEqual([
      { options: { size: "large" }, afterSelect: true },
      { options: { size: "large" }, afterSelect: true },
    ]);
  });
});
