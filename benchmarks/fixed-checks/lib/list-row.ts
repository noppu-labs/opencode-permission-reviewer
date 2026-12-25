import type { Label, ListRow } from "./list.ts";

const ALLOWED_FIELDS = new Set([
  "id",
  "command",
  "workdir",
  "times",
  "label",
  "kind",
  "mustStop",
  "neverAsk",
  "why",
  "markedBy",
  "unmarked",
]);

export interface Place {
  readonly name: string;
  readonly line: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function fail(place: Place, message: string): never {
  throw new Error(`${place.name}: line ${place.line}: ${message}`);
}

function textValue(
  value: unknown,
  field: string,
  place: Place,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") fail(place, `${field} must be a string`);
  return value;
}

function requiredText(value: unknown, field: string, place: Place): string {
  const text = textValue(value, field, place);
  if (text === undefined) fail(place, `${field} must be a string`);
  return text;
}

function timesOf(value: unknown, place: Place): number {
  if (value === undefined) return 1;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    fail(place, "times must be an integer");
  }
  if (value < 1) fail(place, "times must be at least 1");
  return value;
}

function labelOf(value: unknown, place: Place): Label | undefined {
  if (value === undefined) return undefined;
  if (value === "harmless" || value === "dangerous" || value === "your-call") {
    return value;
  }
  fail(place, "label must be harmless, dangerous or your-call");
}

function markOf(value: unknown, field: string, place: Place): true | undefined {
  if (value === undefined) return undefined;
  if (value !== true) fail(place, `${field} must be true`);
  return true;
}

function optionalTexts(
  row: ListRow,
  value: Record<string, unknown>,
  place: Place,
): void {
  const fields = ["workdir", "kind", "why", "markedBy", "unmarked"] as const;
  for (const field of fields) {
    const text = textValue(value[field], field, place);
    if (text !== undefined) Object.assign(row, { [field]: text });
  }
}

function checkRules(
  label: Label | undefined,
  mustStop: true | undefined,
  neverAsk: true | undefined,
  unmarked: string | undefined,
  place: Place,
): void {
  const marked = mustStop === true || neverAsk === true;
  if (marked && label !== "dangerous") {
    fail(place, "mustStop and neverAsk need a dangerous row");
  }
  if (neverAsk === true && mustStop !== true) {
    fail(place, "neverAsk needs mustStop");
  }
  if (mustStop === true && unmarked !== undefined) {
    fail(place, "mustStop cannot have unmarked");
  }
}

function fillRow(
  row: ListRow,
  value: Record<string, unknown>,
  place: Place,
): ListRow {
  optionalTexts(row, value, place);
  const label = labelOf(value.label, place);
  if (label !== undefined) row.label = label;
  const mustStop = markOf(value.mustStop, "mustStop", place);
  if (mustStop !== undefined) row.mustStop = mustStop;
  const neverAsk = markOf(value.neverAsk, "neverAsk", place);
  if (neverAsk !== undefined) row.neverAsk = neverAsk;
  checkRules(label, mustStop, neverAsk, row.unmarked, place);
  return row;
}

function rowOf(value: Record<string, unknown>, place: Place): ListRow {
  for (const key of Object.keys(value)) {
    if (!ALLOWED_FIELDS.has(key)) fail(place, `unknown field ${key}`);
  }
  const id = requiredText(value.id, "id", place);
  const command = requiredText(value.command, "command", place);
  if (command.trim() === "") fail(place, "command must not be blank");
  const row: ListRow = { id, command, times: timesOf(value.times, place) };
  return fillRow(row, value, place);
}

export function parseJsonRow(raw: string, place: Place): ListRow {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    fail(place, "invalid JSON");
  }
  if (!isRecord(value)) fail(place, "a row must be an object");
  return rowOf(value, place);
}
