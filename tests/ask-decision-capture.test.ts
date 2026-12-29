import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import {
  AskDecisionRegistry,
  DISMISSED_ANSWER,
} from "../src/modules/context/services/ask-decisions.ts";
import {
  NO_QUESTION_TEXT,
  UNANSWERED,
} from "../src/modules/context/services/ask-events.ts";
import { buildEvidence } from "../src/modules/context/services/prompt/context.ts";
import { askDecisionsField } from "../src/modules/review/services/audit-record/review-audit-facts.ts";
import {
  captured,
  evidenceEnvelope,
  evidenceLines,
  isWellFormed,
  parseLine,
  render,
  v2,
  v2Single,
} from "./ask-decision-helpers.ts";
import {
  GITHUB_PAT,
  SK_CREDENTIAL_LONG,
} from "./fixtures/synthetic-secrets.ts";
import { defined } from "./helpers.ts";

describe("ask decision capture", () => {
  test("label keeps 160, clips 161 with a space and keeps titles whole", () => {
    const long = "a".repeat(160);
    const value = "password: default";
    const before = "x".repeat(158 - value.length);
    const header = `${before}${value} tail`;
    const redactedAtCut = `${".".repeat(150)}${SK_CREDENTIAL_LONG}${"b".repeat(20)}`;
    const emojiAtCut = `${".".repeat(157)}😀${"b".repeat(10)}`;
    const decisions = captured([
      { header: long, question: "Q0?" },
      { header: "a".repeat(161), question: "Q1?" },
      { header, question: "Q2?" },
      { header: redactedAtCut, question: "Q3?" },
      { header: emojiAtCut, question: "Q4?" },
    ]);
    expect(decisions[0]?.label).toBe(long);
    expect(decisions[1]?.label).toBe(`${"a".repeat(158)} …`);
    expect(decisions[1]?.label).toHaveLength(160);
    expect(decisions[2]?.label).toBe(`${before}${value} …`);
    expect(decisions[2]?.label).toHaveLength(160);
    expect(decisions[2]?.label).not.toContain("[REDACTED");
    expect(decisions[3]?.label).toBe(`${".".repeat(150)} …`);
    expect(decisions[3]?.label).not.toMatch(/REDACTED|openai|sk-/);
    expect(decisions[4]?.label).toBe(`${".".repeat(157)} …`);
    expect(isWellFormed(decisions[4]?.label ?? "")).toBe(true);
    const evidence = buildEvidence(
      evidenceEnvelope([defined(decisions[2], "label decision")]),
      { ...DEFAULT_CONFIG },
    );
    expect(evidence).toContain(`${before}${value} …`);
    expect(evidence).not.toContain("[REDACTED");

    const title = `Release ${"for the team ".repeat(7)}!`;
    expect(title).toHaveLength(100);
    const titled = v2Single(
      [{ key: "confirm", title: "Confirm", description: "Ship?" }],
      title,
    );
    expect(titled.label).toBe(`${title} / Confirm`);
    const titledEvidence = buildEvidence(evidenceEnvelope([titled]), {
      ...DEFAULT_CONFIG,
    });
    expect(titledEvidence).toContain(`Agent label: ⟦ ${title} / Confirm ⟧`);
  });

  test("control characters inside values leave no part in evidence or audit", () => {
    const controls = ["\u0000", "\b", "\u0085", "\u001b", "\uD800"];
    const decisions = controls.flatMap((control) =>
      captured(
        [
          {
            question: `First password=abcd${control}efghijkl`,
          },
        ],
        [[`Second password=abcdefghij${control}klmnop`]],
      ),
    );
    const evidence = buildEvidence(evidenceEnvelope(decisions), {
      ...DEFAULT_CONFIG,
    });
    const auditJson = JSON.stringify(
      askDecisionsField(decisions).askDecisions ?? [],
    );
    for (const forbidden of ["abcd", "efghijkl", "klmnop", "abcdefghij"]) {
      expect(evidence).not.toContain(forbidden);
      expect(auditJson).not.toContain(forbidden);
    }
    expect(evidence).toContain("[REDACTED:credential]");
    expect(auditJson).toContain("[REDACTED:credential]");
    const splitKey = captured(
      [{ question: "password\u0000=abcdefgh" }],
      [["Yes"]],
    );
    expect(
      buildEvidence(evidenceEnvelope(splitKey), { ...DEFAULT_CONFIG }),
    ).not.toContain("abcdefgh");
    expect(
      JSON.stringify(askDecisionsField(splitKey).askDecisions ?? []),
    ).not.toContain("abcdefgh");
    const lone = captured([{ question: "Before\uD800after" }])[0];
    expect(lone?.question).toBe("Before after");
    expect(isWellFormed(lone?.question ?? "")).toBe(true);
  });

  test("credential marks across head, tail and label cuts leave no part", () => {
    const value = "abcdefghijklmnop";
    const raw = `password=${value}`;
    const mark = "[REDACTED:credential]";
    const offsets = Array.from({ length: 51 }, (_, index) => index - 25);
    const check = (text: string, limit: number): void => {
      expect(text.length).toBeLessThanOrEqual(limit);
      expect(text).not.toContain(value);
      expect(text.replaceAll(mark, "")).not.toMatch(/REDACTED|credential\]/);
    };
    const headTexts = offsets.map(
      (offset) => `${".".repeat(291 + offset)}${raw} ${".".repeat(700)}`,
    );
    const tailTexts = offsets.map(
      (offset) => `${".".repeat(700)}${raw} ${".".repeat(168 + offset)}`,
    );
    for (const text of [...headTexts, ...tailTexts]) {
      const question = captured([{ question: text }])[0]?.question ?? "";
      const answer =
        captured([{ question: "Question?" }], [[text]])[0]?.answer ?? "";
      check(question, 600);
      check(answer, 600);
      expect(question).toContain('<elided characters="');
      expect(answer).toContain('<elided characters="');
    }
    for (const offset of offsets) {
      const header = `${".".repeat(139 + offset)}${raw} ${".".repeat(50)}`;
      const label = captured([{ header, question: "Q?" }])[0]?.label ?? "";
      check(label, 160);
      expect(label).toContain(" …");
    }
  });

  test("V2 headers stay as labels and questions in buildEvidence while credentials stay redacted", () => {
    const headers = ["Session", "Credentials", "Secret", "Password", "Token"];
    const fields = headers.map((header, index) => ({
      key: header.toLowerCase(),
      title: header,
      description: `Configuring case ${index} now?`,
    }));
    const benign = v2();
    benign.ask("form_benign", fields);
    benign.reply(
      "form_benign",
      Object.fromEntries(fields.map((field) => [field.key, "Yes"])),
    );
    const benignDecisions = benign.decisions();
    const benignEvidence = buildEvidence(evidenceEnvelope(benignDecisions), {
      ...DEFAULT_CONFIG,
    });
    for (const field of fields) {
      expect(
        benignDecisions.find((item) => item.question === field.description)
          ?.label,
      ).toBe(field.title);
      expect(benignEvidence).toContain(
        `Agent label: ⟦ ${field.title} ⟧ Q: ⟦ ${field.description} ⟧`,
      );
    }
    expect(benignEvidence).not.toContain("[REDACTED");

    const secret = v2();
    secret.ask("form_secret", [
      {
        key: "cred",
        title: `Use ${GITHUB_PAT}`,
        description: `Run with ${SK_CREDENTIAL_LONG}?`,
      },
    ]);
    secret.reply("form_secret", { cred: "Yes" });
    const secretEvidence = buildEvidence(evidenceEnvelope(secret.decisions()), {
      ...DEFAULT_CONFIG,
    });
    expect(secretEvidence).not.toContain(GITHUB_PAT);
    expect(secretEvidence).not.toContain(SK_CREDENTIAL_LONG);
    expect(secretEvidence).toContain("[REDACTED:github]");
    expect(secretEvidence).toContain("[REDACTED:openai]");
  });

  test("V2 form labels and questions follow the form shape", () => {
    const longHeader = v2Single([
      {
        key: "ignored",
        title: "h".repeat(400),
        description: "Keep the whole question?",
      },
    ]);
    expect(longHeader.question).toBe("Keep the whole question?");
    expect(longHeader.label).toBe(`${"h".repeat(158)} …`);
    expect(longHeader.label).toHaveLength(160);

    const prod = v2Single([
      {
        key: "prod",
        title: "Prod",
        description: "Deploy the product page now?",
      },
    ]);
    expect(prod.label).toBe("Prod");
    expect(prod.question).toBe("Deploy the product page now?");

    const titled = v2Single(
      [{ key: "deploy", title: "Deploy", description: "Ship it?" }],
      "Release",
    );
    expect(titled.label).toBe("Release / Deploy");
    expect(titled.question).toBe("Ship it?");

    const noTitle = v2Single([{ key: "approve", description: "Proceed?" }]);
    expect(noTitle.label).toBe("approve");
    expect(noTitle.question).toBe("Proceed?");

    const noDescription = v2Single(
      [{ key: "deploy", title: "Deploy" }],
      "Release",
    );
    expect(noDescription.question).toBe("Release / Deploy");
    expect(Object.hasOwn(noDescription, "label")).toBe(false);
  });

  test("V2 unusable descriptions, multi-question answers and dismissals keep their pairing", () => {
    const plain = v2();
    plain.ask(
      "form_plain",
      [
        { key: "plain" },
        { key: "number", title: "Number", description: 7 },
        { key: "nil", title: "Null", description: null },
        { key: "blank", title: "Blank", description: "   " },
      ],
      "Scope",
    );
    plain.reply("form_plain", {});
    const plainDecisions = plain.decisions();
    expect(plainDecisions.map((item) => item.question)).toEqual([
      "Scope / plain",
      "Scope / Number",
      "Scope / Null",
      "Scope / Blank",
    ]);
    expect(plainDecisions.every((item) => !("label" in item))).toBe(true);

    const multi = v2();
    multi.ask("form_multi", [
      {
        key: "checks",
        title: "Targets",
        description: "Which targets?",
        type: "multiselect",
        options: [
          { value: "a", label: "Alpha" },
          { value: "b", label: "Beta" },
        ],
      },
      { key: "note", title: "Note", description: "Any note?", type: "text" },
    ]);
    multi.reply("form_multi", {
      checks: ["a", "b"],
      note: "custom text not an option",
    });
    const multiRows = multi.lines().map(parseLine);
    expect(multiRows.map((line) => line.answer)).toEqual([
      "Alpha, Beta",
      "custom text not an option",
    ]);
    expect(multiRows.map((line) => line.label)).toEqual(["Targets", "Note"]);

    const pair = v2();
    pair.ask("form_two", [
      { key: "keep", title: "Keep", description: "Keep the change?" },
      { key: "push", title: "Push", description: "Push the branch?" },
    ]);
    pair.reply("form_two", { keep: "Yes" });
    const pairRows = pair.lines().map(parseLine);
    expect(pairRows.map((line) => line.answer)).toEqual(["Yes", UNANSWERED]);
    expect(pair.lines()[1]).toEndWith(`A: ${UNANSWERED}`);

    const dismissed = v2();
    dismissed.ask("form_cancel", [
      { key: "one", description: "First?" },
      { key: "two", description: "Second?" },
    ]);
    dismissed.cancel("form_cancel");
    const dismissedRows = dismissed.lines().map(parseLine);
    expect(dismissedRows).toHaveLength(2);
    expect(
      dismissedRows.every((line) => line.answer === DISMISSED_ANSWER),
    ).toBe(true);
    expect(
      dismissed
        .lines()
        .every((line) => line.endsWith(`A: ${DISMISSED_ANSWER}`)),
    ).toBe(true);
  });

  test("null question entries, blank answers and blank titles keep their place or fall back", () => {
    const registry = new AskDecisionRegistry();
    expect(() =>
      registry.observe({
        type: "question.asked",
        properties: {
          id: "que_null",
          sessionID: "ses_main",
          questions: [{ question: "First?" }, null, { question: "Third?" }],
        },
      }),
    ).not.toThrow();
    registry.observe({
      type: "question.replied",
      properties: {
        requestID: "que_null",
        answers: [["A"], ["B"], ["C"]],
      },
    });
    const decisions = registry.recentFor(["ses_main"]);
    expect(decisions.map((item) => item.question)).toEqual([
      "First?",
      NO_QUESTION_TEXT,
      "Third?",
    ]);
    expect(decisions.map((item) => item.answer)).toEqual(["A", "B", "C"]);

    const blank = captured(
      [{ question: "Q1?" }, { question: "Q2?" }],
      [["   "], []],
    );
    expect(blank.map((item) => [item.answer, item.noAnswer])).toEqual([
      [UNANSWERED, true],
      [UNANSWERED, true],
    ]);

    const form = v2();
    form.ask(
      "form_blank",
      [
        { key: "field", title: "Field", description: "Q1?" },
        { key: "fallback", title: "   ", description: "Q2?" },
      ],
      "   ",
    );
    form.reply("form_blank", { field: "Yes", fallback: "Yes" });
    expect(form.decisions().map((item) => item.label)).toEqual([
      "Field",
      "fallback",
    ]);
  });

  test("OpenCode 1 headers become labels only when usable", () => {
    const decisions = captured([
      { question: "Q0?", header: "Header" },
      { question: "Q1?" },
      { question: "Q2?", header: "   " },
      { question: "Q3?", header: 7 },
    ]);
    expect(decisions[0]?.label).toBe("Header");
    for (const item of decisions.slice(1))
      expect(Object.hasOwn(item, "label")).toBe(false);
  });

  test("OpenCode 1 label with blank question keeps one answer line", () => {
    const decisions = captured(
      [{ header: "Deploy to prod?", question: "   " }],
      [["No"]],
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      label: "Deploy to prod?",
      question: NO_QUESTION_TEXT,
      answer: "No",
    });
    const lines = evidenceLines(decisions);
    expect(lines).toHaveLength(1);
    expect(parseLine(defined(lines[0], "line"))).toEqual({
      label: "Deploy to prod?",
      question: NO_QUESTION_TEXT,
      answer: "No",
    });
  });

  test("a non-list first answer is Unanswered and the second keeps its answer", () => {
    const decisions = captured(
      [{ question: "First?" }, { question: "Second?" }],
      [42, ["No"]],
    );
    expect(decisions).toHaveLength(2);
    expect(decisions[0]).toMatchObject({
      question: "First?",
      answer: UNANSWERED,
      noAnswer: true,
    });
    expect(decisions[1]).toMatchObject({
      question: "Second?",
      answer: "No",
    });
    expect(
      Object.hasOwn(defined(decisions[1], "second decision"), "noAnswer"),
    ).toBe(false);
  });

  test("emoji at head and tail cuts leave well-formed lines", () => {
    const headQuestion = `${".".repeat(299)}😀${".".repeat(700)}`;
    const tailQuestion = `${".".repeat(700)}😀${".".repeat(179)}`;
    const lines = render(
      captured([{ question: headQuestion }, { question: tailQuestion }]),
    ).split("\n");
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(isWellFormed(line)).toBe(true);
      expect(line).not.toMatch(/\\ud/i);
    }
  });
});
