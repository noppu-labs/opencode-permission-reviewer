import { redactSecrets } from "../../../utils/redact.ts";
import type { TranscriptMark } from "../models/review-envelope.ts";
import { truncateKeepEnd } from "./prompt-budget.ts";

export const MESSAGE_SEPARATOR = "\n\n";

export interface MarkedTranscript {
  transcript: string;
  transcriptMarks: readonly TranscriptMark[];
}

export function redactedMarks(
  marks: readonly TranscriptMark[],
  raw: string,
  body: string,
): readonly TranscriptMark[] {
  // Redaction changed nothing, so every place is the same.
  if (body === raw) return marks;
  const placed: TranscriptMark[] = [];
  for (const mark of marks) {
    if (mark.at === 0) {
      placed.push({ at: 0, label: mark.label });
      continue;
    }
    const line = mark.label === "" ? "" : `${mark.label}\n`;
    const prefix = redactSecrets(raw.slice(0, mark.at) + line);
    if (!prefix.endsWith(line) || !body.startsWith(prefix)) {
      const previous = placed.at(-1);
      if (previous !== undefined) previous.label = "";
      continue;
    }
    placed.push({ at: prefix.length - line.length, label: mark.label });
  }
  return placed;
}

export function cutTranscript(
  text: MarkedTranscript,
  max: number,
): MarkedTranscript | undefined {
  const { transcript } = text;
  const marks = text.transcriptMarks;
  if (transcript.length <= max) return text;
  if (marks.length === 0)
    return {
      transcript: truncateKeepEnd(transcript, max),
      transcriptMarks: [],
    };
  const length = transcript.length;
  const cutAt = (label: string): { cutMark: string; from: number } => {
    const room = max - label.length - 1;
    const cutMark = `<truncated characters="${length - room}" />\n`;
    return { cutMark, from: length - Math.max(0, room - cutMark.length) };
  };
  const found = marks.findIndex((mark, index) => {
    const { from } = cutAt(mark.label);
    const next = marks[index + 1];
    const end =
      next === undefined ? length : next.at - MESSAGE_SEPARATOR.length;
    return from < end;
  });
  const index = found === -1 ? marks.length - 1 : found;
  const mark = marks[index];
  if (mark === undefined) return undefined;
  if (mark.label === "") return undefined;
  const { cutMark, from } = cutAt(mark.label);
  const start = transcript.startsWith(`${mark.label}\n`, mark.at)
    ? mark.at + mark.label.length + 1
    : mark.at;
  const cutFrom = Math.max(from, start);
  const head = `${mark.label}\n${cutMark}`;
  const shift = head.length - cutFrom;
  return {
    transcript: head + transcript.slice(cutFrom),
    transcriptMarks: [
      { at: 0, label: mark.label },
      ...marks.slice(index + 1).map((later) => ({
        at: later.at + shift,
        label: later.label,
      })),
    ],
  };
}
