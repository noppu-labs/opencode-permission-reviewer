// Question events from the host, normalized: asked payloads into question texts, replies into per-question answers, rejections into their target.

import { isRecord } from "../../../utils/is-record.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import { clipRedacted, elideRedacted } from "./prompt-budget.ts";

/** Word the host uses for sub-questions the user left unanswered. */
export const UNANSWERED = "Unanswered";

/** Placeholder for a malformed or blank question entry, keeping positions. */
export const NO_QUESTION_TEXT = "(no question text)";

export const QUESTION_MAX_CHARS = 600;
const ANSWER_MAX_CHARS = 600;
const LABEL_MAX_CHARS = 60;
const WHITESPACE_OR_CONTROL = /[\s\p{Cc}\p{Cs}]+/gu;

export interface AskedQuestion {
  label?: string;
  question: string;
}

interface QuestionShape {
  id: string;
  sessionID: string;
  questions: AskedQuestion[];
}

interface ReplyShape {
  requestID: string;
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  // Collapse whitespace and control characters so text cannot forge evidence lines.
  const flat = value.replace(WHITESPACE_OR_CONTROL, " ").trim();
  return flat ? redactSecrets(flat) : undefined;
}

function parseAskedQuestion(raw: unknown): {
  label?: string;
  question?: string;
} {
  if (!isRecord(raw)) return {};
  const label = cleanText(raw.header);
  const question = cleanText(raw.question);
  return {
    ...(label === undefined
      ? {}
      : { label: clipRedacted(label, LABEL_MAX_CHARS) }),
    ...(question === undefined
      ? {}
      : { question: elideRedacted(question, QUESTION_MAX_CHARS) }),
  };
}

/** Normalize a `question.(v2.)asked` payload into questions and labels. */
export function parseAsked(properties: unknown): QuestionShape | undefined {
  if (!isRecord(properties)) return;
  if (
    typeof properties.id !== "string" ||
    typeof properties.sessionID !== "string"
  )
    return;
  if (!Array.isArray(properties.questions)) return;
  const parsed = properties.questions.map(parseAskedQuestion);
  if (
    parsed.every(
      (entry) => entry.question === undefined && entry.label === undefined,
    )
  )
    return;
  const questions = parsed.map((entry) => ({
    ...(entry.label === undefined ? {} : { label: entry.label }),
    question: entry.question ?? NO_QUESTION_TEXT,
  }));
  return { id: properties.id, sessionID: properties.sessionID, questions };
}

/** Normalize a `question.(v2.)replied` payload into per-question answers. */
export function parseReply(
  properties: unknown,
): { requestID: string; answers: Array<string | undefined> } | undefined {
  if (!isRecord(properties)) return;
  if (typeof properties.requestID !== "string") return;
  if (!Array.isArray(properties.answers)) return;
  if (properties.answers.length === 0) return;
  const answers = properties.answers.map((raw): string | undefined => {
    if (!Array.isArray(raw)) return undefined;
    const labels = raw.filter(
      (label): label is string => typeof label === "string",
    );
    if (labels.length === 0) return undefined;
    const text = cleanText(labels.join(", "));
    return text === undefined
      ? undefined
      : elideRedacted(text, ANSWER_MAX_CHARS);
  });
  return { requestID: properties.requestID, answers };
}

export function parseReplyTarget(properties: unknown): ReplyShape | undefined {
  if (!isRecord(properties)) return;
  return typeof properties.requestID === "string"
    ? { requestID: properties.requestID }
    : undefined;
}
