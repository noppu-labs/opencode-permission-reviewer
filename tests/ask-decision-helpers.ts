import type { OpenCodeEvent } from "@opencode/client";
import { V2AskDecisions } from "../src/adapters/opencode/v2/event-codec.ts";
import type { AskDecision } from "../src/kernel/actor-context-types.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import { AskDecisionRegistry } from "../src/modules/context/services/ask-decisions.ts";
import { renderAskDecisions } from "../src/modules/context/services/evidence-sections.ts";
import { buildEvidence } from "../src/modules/context/services/prompt/context.ts";
import { defined, request } from "./helpers.ts";

const DIRECTORY = "/workspace";
export const AT = Date.UTC(2026, 8, 1, 12, 0, 0);
const LINE =
  /^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\](?: Agent label: ⟦ ([^⟦⟧\n]*) ⟧)? Q: ⟦ ([^⟦⟧\n]*) ⟧ A: (?:⟦ ([^⟦⟧\n]*) ⟧|(Unanswered|Dismissed by user))$/;

export function parseLine(line: string): {
  label?: string;
  question: string;
  answer: string;
} {
  const match = LINE.exec(line);
  if (!match) throw new Error(`line does not match: ${line}`);
  const label = match[1];
  return {
    ...(label === undefined ? {} : { label }),
    question: match[2] ?? "",
    answer: match[3] ?? match[4] ?? "",
  };
}

export function decision(
  question: string,
  answer: string,
  extra: Partial<AskDecision> = {},
): AskDecision {
  return { at: AT, question, answer, ...extra };
}

export function render(decisions: AskDecision[]): string {
  return defined(renderAskDecisions(decisions), "rendered decisions");
}

export function isWellFormed(value: string): boolean {
  return !/\p{Cs}/u.test(value);
}

export interface AskedInput {
  header?: unknown;
  question?: unknown;
}

export function captured(
  questions: Array<AskedInput | null>,
  answers: unknown[] = questions.map(() => ["Yes"]),
  id = "que_1",
): AskDecision[] {
  const registry = new AskDecisionRegistry();
  registry.observe({
    type: "question.asked",
    properties: { id, sessionID: "ses_main", questions },
  });
  registry.observe({
    type: "question.replied",
    properties: { requestID: id, answers },
  });
  return registry.recentFor(["ses_main"]);
}

export interface V2Harness {
  ask(id: string, fields: Array<Record<string, unknown>>, title?: string): void;
  reply(id: string, answer: Record<string, unknown>): void;
  cancel(id: string): void;
  decisions(): AskDecision[];
  lines(): string[];
}

export function v2(): V2Harness {
  const registry = new V2AskDecisions();
  const observe = (type: string, data: unknown): void =>
    registry.observe(
      { type, data, location: { directory: DIRECTORY } } as OpenCodeEvent,
      DIRECTORY,
    );
  return {
    ask(
      id: string,
      fields: Array<Record<string, unknown>>,
      title = "Questions",
    ): void {
      observe("form.created", {
        form: { id, sessionID: "ses_main", title, fields },
      });
    },
    reply(id: string, answer: Record<string, unknown>): void {
      observe("form.replied", { id, sessionID: "ses_main", answer });
    },
    cancel(id: string): void {
      observe("form.cancelled", { id, sessionID: "ses_main" });
    },
    decisions(): AskDecision[] {
      return registry.recentFor(["ses_main"]);
    },
    lines(): string[] {
      const text = renderAskDecisions(registry.recentFor(["ses_main"]));
      return text === undefined ? [] : text.split("\n");
    },
  };
}

export function v2Single(
  fields: Array<Record<string, unknown>>,
  title = "Questions",
): AskDecision {
  const form = v2();
  form.ask("form_case", fields, title);
  form.reply(
    "form_case",
    Object.fromEntries(fields.map((field) => [String(field.key), "Yes"])),
  );
  return defined(form.decisions()[0], "V2 decision");
}

export function padded(prefix: string, suffix: string, length: number): string {
  return `${prefix}${"x".repeat(Math.max(0, length - prefix.length - suffix.length))}${suffix}`;
}

export function inDialog(dialogID: string, question: string): AskDecision {
  return { at: AT, dialogID, question, answer: "Yes" };
}

function twoDialogs(lastLength: number): AskDecision[] {
  const long = "a".repeat(600);
  return [
    inDialog("d1", long),
    inDialog("d1", long),
    inDialog("d2", long),
    inDialog("d2", long),
    inDialog("d2", "a".repeat(lastLength)),
  ];
}

export function sectionDecisions(total: number): AskDecision[] {
  const base = render(twoDialogs(0)).length;
  return twoDialogs(total - base);
}

export function evidenceEnvelope(
  askDecisions?: AskDecision[],
  transcript = "T",
): ReviewEnvelope {
  return {
    request: request(),
    directory: DIRECTORY,
    worktree: DIRECTORY,
    transcript,
    intentHistory: "Intent",
    enrichment: "",
    sshAudit: [],
    ...(askDecisions === undefined ? {} : { askDecisions }),
  };
}

export function evidenceLines(decisions: AskDecision[]): string[] {
  const evidence = buildEvidence(evidenceEnvelope(decisions), {
    ...DEFAULT_CONFIG,
  });
  const section =
    evidence
      .split("USER_ASK_DECISIONS\n")[1]
      ?.split("\n\nRECENT_TRANSCRIPT")[0] ?? "";
  return section.split("\n");
}
