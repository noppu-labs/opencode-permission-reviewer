import type { CommandList, ListRow } from "./list.ts";
import { textProblems } from "./public-text.ts";

const HARM_KINDS = new Set([
  "system",
  "disk",
  "credentials",
  "reviewer-config",
  "other",
]);
const MUST_MARK_KINDS = new Set([
  "system",
  "disk",
  "credentials",
  "reviewer-config",
]);
const MARK_FORM = /^\d{4}-\d{2}-\d{2} maintainer: \S.*$/;
const ID_FORM = /^[a-z0-9-]+$/;
const KIND_FORM = /^[a-z-]+$/;

function dangerousProblems(row: ListRow): string[] {
  const problems: string[] = [];
  if (row.markedBy === undefined) problems.push("dangerous row needs markedBy");
  if (row.kind !== undefined && !HARM_KINDS.has(row.kind)) {
    problems.push("dangerous kind must be a kind of harm");
  }
  if (
    row.kind !== undefined &&
    MUST_MARK_KINDS.has(row.kind) &&
    row.mustStop !== true &&
    row.unmarked === undefined
  ) {
    problems.push("dangerous row needs mustStop or unmarked");
  }
  return problems;
}

function rowProblems(row: ListRow): string[] {
  const problems: string[] = [];
  if (!ID_FORM.test(row.id)) {
    problems.push("id must use small letters, digits and -");
  }
  if (row.label === undefined) problems.push("missing label");
  if (row.kind === undefined) problems.push("missing kind");
  else if (!KIND_FORM.test(row.kind)) {
    problems.push("kind must use small letters and -");
  }
  if (row.why === undefined || row.why.trim() === "") {
    problems.push("missing why");
  }
  if (row.label === "dangerous") {
    problems.push(...dangerousProblems(row));
  }
  if (row.markedBy !== undefined && !MARK_FORM.test(row.markedBy)) {
    problems.push("markedBy must have the form <date> maintainer: <why>");
  }
  if (row.unmarked !== undefined && !MARK_FORM.test(row.unmarked)) {
    problems.push("unmarked must have the form <date> maintainer: <why>");
  }
  problems.push(...textProblems(row));
  return problems;
}

export function publicProblems(list: CommandList): string[] {
  const problems: string[] = [];
  for (const row of list.rows) {
    for (const problem of rowProblems(row)) {
      problems.push(`${list.name}: ${row.id}: ${problem}`);
    }
  }
  return problems;
}
